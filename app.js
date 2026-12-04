const $ = (s) => document.querySelector(s);
const els = {
  hero: $('#hero'), loading: $('#loading'), report: $('#report'), file: $('#fileInput'),
  drop: $('#dropzone'), progress: $('#progressBar'), loadingText: $('#loadingText'), tabs: $('#deviceTabs')
};
let allRecords = [], currentDevice = '全部耳机';
const productAssets=['./assets/earbuds-pro.png','./assets/earbuds-openfit.png','./assets/headphones-max.png'];

$('#pickButton').addEventListener('click', () => els.file.click());
els.file.addEventListener('change', () => els.file.files[0] && handleFile(els.file.files[0]));
['dragenter','dragover'].forEach(e => els.drop.addEventListener(e, x => {x.preventDefault();els.drop.classList.add('drag')}));
['dragleave','drop'].forEach(e => els.drop.addEventListener(e, x => {x.preventDefault();els.drop.classList.remove('drag')}));
els.drop.addEventListener('drop', e => e.dataTransfer.files[0] && handleFile(e.dataTransfer.files[0]));
$('#guideButton').addEventListener('click', () => $('#guideDialog').showModal());
$('#closeGuide').addEventListener('click', () => $('#guideDialog').close());
$('#resetButton').addEventListener('click', () => reset());
$('#demoButton').addEventListener('click', () => showDemo());

function setStage(text, pct){ els.loadingText.textContent = text; els.progress.style.width = `${pct}%`; }
function showLoading(){ productAssets.forEach(src=>{const image=new Image();image.src=src}); els.hero.classList.add('hidden'); els.report.classList.add('hidden'); els.loading.classList.remove('hidden'); scrollTo({top:0}); }
function reset(){ allRecords=[]; els.file.value=''; els.loading.classList.add('hidden'); els.report.classList.add('hidden'); els.hero.classList.remove('hidden'); scrollTo({top:0,behavior:'smooth'}); }
function showError(message){ const box=$('#errorBox'); $('#errorText').textContent=message; box.classList.remove('hidden'); box.setAttribute('tabindex','-1'); box.focus(); }

async function handleFile(file){
  if(!/\.(zip|xml)$/i.test(file.name)) return alert('请选择 Apple 健康导出的 export.zip 或 export.xml');
  $('#errorBox').classList.add('hidden');
  showLoading(); setStage('正在读取文件…', 8);
  try{
    let source = file;
    if(/\.zip$/i.test(file.name)){ setStage(`正在定位 export.xml…（${formatBytes(file.size)}）`, 18); source = await extractXmlFromZip(file); }
    setStage('正在扫描耳机音频记录…', 32);
    allRecords = await parseHealthXml(source, (p) => setStage(`已读取 ${p.mb} MB，发现 ${p.count.toLocaleString()} 条记录`, 32 + Math.min(55,p.ratio*55)));
    if(!allRecords.length) throw new Error('没有找到耳机音频级别记录。请在「健康 → 浏览 → 听觉 → 耳机音频级别」确认是否有数据。');
    setStage('正在生成你的报告…', 94); await new Promise(r=>setTimeout(r,350)); render(allRecords);
  }catch(err){ reset(); showError(err.message || '未知错误。你也可以先解压 ZIP，然后直接选择 apple_health_export 文件夹里的 export.xml。'); }
}

async function extractXmlFromZip(file){
  const tailSize = Math.min(file.size, 131072), tailStart=file.size-tailSize, tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
  let eocd=-1; for(let i=tail.length-22;i>=0;i--) if(read32(tail,i)===0x06054b50){eocd=i;break}
  if(eocd<0) throw new Error('不是有效的 ZIP 文件');
  let count=read16(tail,eocd+10), cdSize=read32(tail,eocd+12), cdOffset=read32(tail,eocd+16);
  if(count===0xffff || cdSize===0xffffffff || cdOffset===0xffffffff){
    const locator=eocd-20;
    if(locator<0 || read32(tail,locator)!==0x07064b50) throw new Error('这是 ZIP64 文件，但目录信息不完整。请先解压后选择 export.xml。');
    const zip64Offset=safe64(tail,locator+8), zip64=new Uint8Array(await file.slice(zip64Offset,zip64Offset+56).arrayBuffer());
    if(read32(zip64,0)!==0x06064b50) throw new Error('ZIP64 目录损坏，请先解压后选择 export.xml。');
    count=safe64(zip64,32); cdSize=safe64(zip64,40); cdOffset=safe64(zip64,48);
  }
  if(cdSize>256*1024*1024) throw new Error('ZIP 文件目录过大，请先解压后选择 export.xml。');
  const cd=new Uint8Array(await file.slice(cdOffset,cdOffset+cdSize).arrayBuffer()); let pos=0,target=null,fallback=null;
  for(let n=0;n<count && pos<cd.length;n++){
    if(read32(cd,pos)!==0x02014b50) break;
    const method=read16(cd,pos+10), nameLen=read16(cd,pos+28), extraLen=read16(cd,pos+30), commentLen=read16(cd,pos+32);
    let uncompressed=read32(cd,pos+24), compressed=read32(cd,pos+20), localOffset=read32(cd,pos+42);
    const name=new TextDecoder().decode(cd.slice(pos+46,pos+46+nameLen));
    if(uncompressed===0xffffffff || compressed===0xffffffff || localOffset===0xffffffff){
      const z=readZip64Extra(cd,pos+46+nameLen,extraLen,{uncompressed,compressed,localOffset});
      ({uncompressed,compressed,localOffset}=z);
    }
    const entry={method,compressed,uncompressed,localOffset,name};
    if(/(^|\/)export\.xml$/i.test(name)){target=entry;break}
    if(/\.xml$/i.test(name) && !/(^|\/)export_cda\.xml$/i.test(name) && (!fallback || uncompressed>fallback.uncompressed)) fallback=entry;
    pos+=46+nameLen+extraLen+commentLen;
  }
  target ||= fallback;
  if(!target) throw new Error('压缩包中没有找到健康数据 XML。请确认它是从 iPhone「健康 → 导出所有健康数据」生成的原始文件。');
  const head=new Uint8Array(await file.slice(target.localOffset,target.localOffset+65536).arrayBuffer());
  if(read32(head,0)!==0x04034b50) throw new Error('ZIP 目录损坏');
  const dataStart=target.localOffset+30+read16(head,26)+read16(head,28), raw=file.slice(dataStart,dataStart+target.compressed);
  if(target.method===0) return {size:target.uncompressed||raw.size,stream:()=>raw.stream()};
  if(target.method===8 && typeof DecompressionStream!=='undefined') return {size:target.uncompressed||0,stream:()=>raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))};
  throw new Error('当前浏览器不支持此 ZIP 压缩格式，请先解压并选择 export.xml');
}
function read16(a,p){return a[p]|a[p+1]<<8} function read32(a,p){return (a[p]|a[p+1]<<8|a[p+2]<<16|a[p+3]<<24)>>>0}
function safe64(a,p){const v=new DataView(a.buffer,a.byteOffset+p,8).getBigUint64(0,true);if(v>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('ZIP 文件过大，超出浏览器可处理范围');return Number(v)}
function readZip64Extra(a,start,length,current){
  const end=start+length;let p=start;
  while(p+4<=end){const id=read16(a,p),size=read16(a,p+2),data=p+4;if(id===1){let q=data;const next=()=>{const v=safe64(a,q);q+=8;return v};return {uncompressed:current.uncompressed===0xffffffff?next():current.uncompressed,compressed:current.compressed===0xffffffff?next():current.compressed,localOffset:current.localOffset===0xffffffff?next():current.localOffset};}p=data+size;}
  throw new Error('ZIP64 文件缺少必要的目录信息，请先解压后选择 export.xml。');
}
function formatBytes(n){return n>1073741824?`${(n/1073741824).toFixed(1)} GB`:`${Math.max(1,Math.round(n/1048576))} MB`}

async function parseHealthXml(blob,onProgress){
  const reader=blob.stream().getReader(), decoder=new TextDecoder(), records=[]; let buffer='',read=0,last=0;
  while(true){
    const {done,value}=await reader.read(); if(done) break; read+=value.length; buffer+=decoder.decode(value,{stream:true});
    const cut=buffer.lastIndexOf('<Record'); if(cut>0){ parseRecordChunk(buffer.slice(0,cut),records); buffer=buffer.slice(cut); }
    if(read-last>2_000_000){last=read;onProgress({mb:(read/1048576).toFixed(0),count:records.length,ratio:blob.size?read/blob.size:0.5});await new Promise(r=>setTimeout(r,0));}
  }
  parseRecordChunk(buffer+decoder.decode(),records); return records;
}
function parseRecordChunk(text,out){
  const re=/<Record\s+([^>]*type="HKQuantityTypeIdentifierHeadphoneAudioExposure"[^>]*)\/?\s*>/g; let m;
  while((m=re.exec(text))){ const a=attrs(m[1]),start=parseAppleDate(a.startDate),end=parseAppleDate(a.endDate); if(!start||!end||end<=start) continue; out.push({start,end,duration:(end-start)/1000,db:Number(a.value)||0,device:deviceName(a)}); }
}
function attrs(s){const o={};s.replace(/([\w:]+)="([^"]*)"/g,(_,k,v)=>(o[k]=decodeXml(v)));return o}
function decodeXml(s){return s.replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>')}
function parseAppleDate(s){
  if(!s)return null;
  const m=s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\s*([+-])(\d{2}):?(\d{2})$/);
  if(!m)return null;
  const millis=Number((m[7]||'0').padEnd(3,'0'));
  const offset=(Number(m[9])*60+Number(m[10]))*(m[8]==='+'?1:-1);
  const time=Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]),Number(m[4]),Number(m[5]),Number(m[6]),millis)-offset*60000;
  const d=new Date(time);return isNaN(d)?null:d;
}
function deviceName(a){ const d=a.device||''; const hit=d.match(/name:([^,>]+)/i)||d.match(/model:([^,>]+)/i); let n=(hit?.[1]||a.sourceName||'未知耳机').trim(); return n.replace(/^['"]|['"]$/g,''); }

function showDemo(){
  showLoading(); setStage('正在生成演示报告…',65); const now=new Date(),devices=['AirPods Pro（第 2 代）','AirPods Max']; allRecords=[];
  let seed=764; const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  for(let day=0;day<365;day++){const n=rand()>.25?Math.floor(rand()*5):0;for(let j=0;j<n;j++){const d=new Date(now);d.setDate(d.getDate()-day);d.setHours(Math.floor(7+rand()*17),Math.floor(rand()*60));const duration=240+rand()*4200;allRecords.push({start:d,end:new Date(+d+duration*1000),duration,db:55+rand()*25,device:devices[rand()>.13?0:1]})}}
  setTimeout(()=>render(allRecords),500);
}

function render(records){
  els.loading.classList.add('hidden'); els.report.classList.remove('hidden'); currentDevice='全部耳机';
  const devices=['全部耳机',...new Set(records.map(r=>r.device))]; els.tabs.innerHTML=devices.map((d,i)=>`<button class="${i?'':'active'}" role="tab" aria-selected="${i?'false':'true'}" tabindex="${i?'-1':'0'}" data-device="${escapeHtml(d)}">${escapeHtml(d)}</button>`).join('');
  const activateTab=b=>{els.tabs.querySelectorAll('button').forEach(x=>{x.classList.remove('active');x.setAttribute('aria-selected','false');x.tabIndex=-1});b.classList.add('active');b.setAttribute('aria-selected','true');b.tabIndex=0;currentDevice=b.dataset.device;renderStats(currentDevice==='全部耳机'?allRecords:allRecords.filter(r=>r.device===currentDevice));};
  const tabButtons=[...els.tabs.querySelectorAll('button')];tabButtons.forEach((b,i)=>{b.addEventListener('click',()=>activateTab(b));b.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const next=e.key==='Home'?0:e.key==='End'?tabButtons.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabButtons.length)%tabButtons.length;tabButtons[next].focus();activateTab(tabButtons[next]);})});
  renderStats(records); scrollTo({top:0,behavior:'smooth'});
}
function renderStats(rs){
  const total=rs.reduce((s,r)=>s+r.duration,0),hours=total/3600,avg=rs.reduce((s,r)=>s+r.db*r.duration,0)/(total||1),dates=rs.map(r=>r.start).sort((a,b)=>a-b);
  renderProduct(rs);
  $('#totalHours').textContent=hours>=1000?Math.round(hours).toLocaleString():hours.toFixed(hours<10?1:0); $('#totalHuman').textContent=`约等于连续播放 ${Math.floor(hours/24).toLocaleString()} 天`;
  $('#sessionCount').textContent=rs.length.toLocaleString(); $('#avgDb').textContent=avg?avg.toFixed(0):'—'; $('#volumeHint').textContent=avg<70?'整体音量较温和':avg<80?'音量处于常见范围':'音量偏高，请注意休息';
  $('#dateRange').textContent=dates.length?`${fmt(dates[0])} — ${fmt(dates.at(-1))} · ${currentDevice}`:'—';
  const daily={};rs.forEach(r=>{const k=key(r.start);daily[k]=(daily[k]||0)+r.duration});const best=Object.entries(daily).sort((a,b)=>b[1]-a[1])[0];
  $('#bestDay').textContent=best?humanDuration(best[1]):'—';$('#bestDayDate').textContent=best?best[0]:'暂无数据';
  renderTrend(daily);renderDayparts(rs);renderPersona(rs,total);
}
function renderProduct(rs){
  let name=currentDevice;
  if(name==='全部耳机'){
    const totals={};rs.forEach(r=>totals[r.device]=(totals[r.device]||0)+r.duration);
    name=Object.entries(totals).sort((a,b)=>b[1]-a[1])[0]?.[0]||'AirPods';
  }
  const value=name.toLowerCase();
  const product=/max|头戴|over.?ear/.test(value)
    ?{src:'./assets/headphones-max.png',kind:'max',label:'头戴式耳机'}
    :/pro|入耳|in.?ear|buds/.test(value)
      ?{src:'./assets/earbuds-pro.png',kind:'pro',label:'入耳式真无线耳机'}
      :{src:'./assets/earbuds-openfit.png',kind:'openfit',label:'开放式真无线耳机'};
  const image=$('#productImage');
  if(image.getAttribute('src')!==product.src) image.src=product.src;
  image.dataset.kind=product.kind;
  image.alt=`${name} · ${product.label}`;
}
function renderTrend(daily){const now=new Date(),vals=[];for(let i=29;i>=0;i--){const d=new Date(now);d.setDate(d.getDate()-i);vals.push({d,key:key(d),v:daily[key(d)]||0})}const max=Math.max(...vals.map(x=>x.v),1);$('#trendChart').innerHTML=vals.map(x=>`<div class="bar ${x.v/max>.55?'hot':''}" style="height:${Math.max(3,x.v/max*100)}%"><span>${x.d.getMonth()+1}/${x.d.getDate()} · ${humanDuration(x.v)}</span></div>`).join('');$('#activeDays').textContent=`${vals.filter(x=>x.v).length} 天活跃`}
function renderDayparts(rs){const parts=[{n:'清晨',r:[5,10],v:0},{n:'白天',r:[10,17],v:0},{n:'夜晚',r:[17,23],v:0},{n:'深夜',r:[23,29],v:0}];rs.forEach(r=>{let h=r.start.getHours();if(h<5)h+=24;const p=parts.find(x=>h>=x.r[0]&&h<x.r[1]);if(p)p.v+=r.duration});const max=Math.max(...parts.map(x=>x.v),1),winner=Math.max(...parts.map(x=>x.v));$('#daypartChart').innerHTML=parts.map(x=>`<div class="part ${x.v===winner?'hot':''}"><small>${Math.round(x.v/3600)}h</small><i style="height:${20+x.v/max*115}px"></i><b>${x.n}</b></div>`).join('')}
function renderPersona(rs,total){const night=rs.filter(r=>r.start.getHours()>=22||r.start.getHours()<5).reduce((s,r)=>s+r.duration,0),morning=rs.filter(r=>r.start.getHours()>=5&&r.start.getHours()<10).reduce((s,r)=>s+r.duration,0);let p=night/total>.35?['◐','深夜漫游者','城市睡去以后，耳机是你的私人放映厅。']:morning/total>.3?['◒','晨光启动者','你习惯用声音开启一天，把清晨调到自己的节拍。']:total/3600>800?['∞','重度声场居民','耳机不是配件，是你日常生活的一部分。']:['◉','节奏收藏家','通勤、专注与放松，你把每段时间都配上了声音。'];$('#personaIcon').textContent=p[0];$('#personaName').textContent=p[1];$('#personaText').textContent=p[2]}
function key(d){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}function fmt(d){return `${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')}`}function humanDuration(s){if(!s)return'0 分钟';const h=Math.floor(s/3600),m=Math.round((s%3600)/60);return h?`${h}小时${m?m+'分':''}`:`${m}分钟`}function escapeHtml(s){return s.replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))}

