export type StationTarget = 'agent' | 'chat' | 'terminal' | 'feed' | 'files';
export interface MapActivity { target: StationTarget; active: boolean; focus?: boolean; firstPerson?: boolean }
type Point = number[];
type Face = { pts: Point[]; color: string; d: number };
type Line = { pts: Point[]; color: string; width: number; glow: number };
export const stationDefs: { target: StationTarget; name: string; color: string; x: number; z: number }[] = [
  {target:'agent',name:'Ядро Codex',color:'#69e8d6',x:0,z:-.65},
  {target:'chat',name:'Чат',color:'#b6a2ff',x:-4.4,z:2.1},
  {target:'terminal',name:'Терминал',color:'#ffc779',x:4.35,z:2.1},
  {target:'feed',name:'События',color:'#7eb7ff',x:3.5,z:-3.6},
  {target:'files',name:'Файлы',color:'#8be1a2',x:-4.7,z:-2.3}
];
export function mountScene(cv: HTMLCanvasElement, isRunning: () => boolean, getView: () => MapActivity,
  position: (target: StationTarget, x: number, y: number) => void) {
const g = cv.getContext('2d');
if (!g) return { reset() {}, demo() {}, stopDemo() {}, dispose() {} };
const context = g;
let angle=0, zoom=1, drag: {x:number;y:number} | null=null, scale=1,cx=0,cy=0,W=0,H=0;
let elevation=.645, roll=0;
let demoStart: number | null=null;
let cameraX=0,cameraY=0,cameraZoom=1,lastFrame=0;
let firstPerson=false;
let eye: Point=[0,1.7,3.9], aim: Point=[0,1.45,-.65];
let right: Point=[1,0,0], upAxis: Point=[0,1,0], forward: Point=[0,0,-1];
const subtract=(a: Point,b: Point)=>a.map((v,i)=>v-b[i]);
const dot=(a: Point,b: Point)=>a.reduce((v,n,i)=>v+n*b[i],0);
const cross=(a: Point,b: Point)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=(a: Point)=>{const n=Math.hypot(...a)||1;return a.map(v=>v/n)};
const cameraSpace=(p: Point)=>{const d=subtract(p,eye);return [dot(d,right),dot(d,upAxis),dot(d,forward)]};
const near=.16;
function screen(p: Point) {
 const f=H*.92;
 return [W*.5+p[0]*f/p[2],H*.52-p[1]*f/p[2]];
}
function nearIntersection(a: Point,b: Point): Point {
 const t=(near-a[2])/(b[2]-a[2]);return a.map((v,i)=>v+(b[i]-v)*t);
}
function clipPolygon(points: Point[]): Point[] {
 const out: Point[]=[];
 for(let i=0;i<points.length;i++){
  const a=points[(i+points.length-1)%points.length],b=points[i];
  if((a[2]>=near)!==(b[2]>=near))out.push(nearIntersection(a,b));
  if(b[2]>=near)out.push(b);
 }
 return out;
}
let faces: Face[]=[], lines: Line[]=[], animation=0, disposed=false;
function schedule() { if (!disposed) animation=requestAnimationFrame(render); }
function down(e: PointerEvent) { if(firstPerson)return; drag={x:e.clientX,y:e.clientY};cv.setPointerCapture(e.pointerId); }
function move(e: PointerEvent) { if(!drag)return;
 const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
 if(e.shiftKey)roll+=dx*.009;
 else { angle+=dx*.009; elevation=Math.max(.12,Math.min(1.48,elevation+dy*.008)); }
 drag={x:e.clientX,y:e.clientY}; }
function up() { drag=null; }
function wheel(e: WheelEvent) { e.preventDefault();if(firstPerson)return;zoom=Math.max(.72,Math.min(1.5,zoom-e.deltaY*.001)); }
cv.addEventListener('pointerdown',down);cv.addEventListener('pointermove',move);
cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',up);
cv.addEventListener('wheel',wheel,{passive:false});
const C=(hex: string)=>{let n=parseInt(hex.replace('#',''),16);return [n>>16&255,n>>8&255,n&255]};
const shade=(hex: string,k: number)=>{let c=C(hex);return 'rgb('+c.map(v=>Math.min(255,Math.round(v*k))).join(',')+')'};
const rgba=(hex: string,a: number)=>'rgba('+C(hex).join(',')+','+a+')';
function rotate(p: Point){let [x,y,z]=p,c=Math.cos(angle),s=Math.sin(angle);return [x*c-z*s,y,x*s+z*c]}
function projectedOffset(p: Point){
 const [x,y,z]=rotate(p);
 const perspective=1/Math.max(.65,1-(x+z+y*.55)*.018);
 const u=(x-z)*.866*scale*perspective;
 const v=((x+z)*Math.sin(elevation)*.707-y*Math.cos(elevation)*1.1)*scale*perspective;
 return [u*Math.cos(roll)-v*Math.sin(roll),u*Math.sin(roll)+v*Math.cos(roll)];
}
function project(p: Point){
 if(firstPerson){const c=cameraSpace(p);return c[2]>=near?screen(c):[-10000,-10000]}
 const [u,v]=projectedOffset(p);
 return [cx+cameraX+u,cy+cameraY+v];
}
function depth(p: Point){if(firstPerson)return -cameraSpace(p)[2];let [x,y,z]=rotate(p);return (x+z)*Math.cos(elevation)+y*Math.sin(elevation)}
function face(pts: Point[],color: string,brightness=1){
 let a=pts[0],b=pts[1],c=pts[2],u=b.map((v,i)=>v-a[i]),v=c.map((n,i)=>n-a[i]);
 let n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],len=Math.hypot(...n)||1;
 // Two-sided directional lighting keeps small architectural details readable.
 let light=.70+.24*Math.abs(n[1]/len)+.14*Math.abs(n[0]/len);
 faces.push({pts,color:shade(color,light*brightness),d:pts.reduce((s,p)=>s+depth(p),0)/pts.length});
}
function line(pts: Point[],color: string,width=1,glow=0){lines.push({pts,color,width,glow})}
function box(x: number,y: number,z: number,w: number,h: number,d: number,color: string){
 let a=[x-w/2,y,z-d/2],b=[x+w/2,y,z-d/2],c=[x+w/2,y,z+d/2],e=[x-w/2,y,z+d/2];
 let up=(p: Point)=>[p[0],y+h,p[2]],A=up(a),B=up(b),D=up(c),E=up(e);
 face([a,b,B,A],color,.75);face([b,c,D,B],color,.83);face([c,e,E,D],color,.90);face([e,a,A,E],color,.78);face([A,B,D,E],color,1.12);
}
function ring(x: number,y: number,z: number,r: number,inner: number,color: string,n=8){
 let p=(i: number,rad: number)=>[x+Math.cos(i*2*Math.PI/n+Math.PI/8)*rad,y,z+Math.sin(i*2*Math.PI/n+Math.PI/8)*rad];
 for(let i=0;i<n;i++)face([p(i,r),p(i+1,r),p(i+1,inner),p(i,inner)],color,1.1);
}
function drum(x: number,y: number,z: number,r: number,h: number,color: string,n=8,rt=r){
 let p=(i: number,rad: number,yy: number)=>[x+Math.cos(i*2*Math.PI/n+Math.PI/8)*rad,yy,z+Math.sin(i*2*Math.PI/n+Math.PI/8)*rad];
 for(let i=0;i<n;i++)face([p(i,r,y),p(i+1,r,y),p(i+1,rt,y+h),p(i,rt,y+h)],color);
 face(Array.from({length:n},(_,i)=>p(i,rt,y+h)),color,1.13);
}
function outlineRing(x: number,y: number,z: number,r: number,color: string,n=8,glow=7){
 line(Array.from({length:n+1},(_,i)=>[x+Math.cos(i*2*Math.PI/n+Math.PI/8)*r,y,z+Math.sin(i*2*Math.PI/n+Math.PI/8)*r]),color,1.25,glow);
}
function rnd(x: number,z: number){let n=Math.sin(x*127.1+z*311.7)*43758.5453;return n-Math.floor(n)}
function floorWorld(){
 // Layered floating platform and a tiled working surface.
 box(0,-.94,0,14.1,.63,10.3,'#27364d');
 box(0,-.32,0,14.25,.23,10.45,'#344963');
 box(0,-1.22,0,13.65,.28,9.9,'#1e2a3e');
 drawFaces();faces=[];
 for(let x=-6.5;x<=6.5;x++)for(let z=-4.5;z<=4.5;z++){
  let n=rnd(x,z),color=n>.75?'#26384c':n>.35?'#243549':'#213247';
  box(x,-.085,z,.976,.085,.976,color);
  if(n>.96&&Math.abs(x)>4)box(x,.003,z,.12,.035,.12,'#52758a');
 }
 for(let i=-6;i<=6;i++){
  box(i,-.64,5.18,.55,.12,.06,i%3===0?'#59bfb8':'#38566c');
  if(i%2===0)box(i,-1.47,4.35,.64,.28,1.1,'#1b283a');
 }
 for(let z=-4;z<=4;z++)box(7.07,-.64,z,.06,.12,.5,'#38566c');
 // Thin perimeter and etched coordinate marks.
 line([[-7.08,.025,-5.16],[7.08,.025,-5.16],[7.08,.025,5.16],[-7.08,.025,5.16],[-7.08,.025,-5.16]],'#4c7889',1.2,3);
 for(let [x,z] of [[-6.7,-4.8],[6.7,-4.8],[-6.7,4.8],[6.7,4.8]]){
  box(x,0,z,.33,.18,.33,'#344a60');box(x,.18,z,.14,.09,.14,'#73d9d1');
 }
}
function routes(t: number){
 let paths=[
 [[0,.045,-.65],[-2.1,.045,-.65],[-2.1,.045,2.1],[-4.4,.045,2.1]],
 [[0,.045,-.65],[2.05,.045,-.65],[2.05,.045,2.1],[4.35,.045,2.1]],
  [[0,.045,-.65],[0,.045,-3.6],[3.5,.045,-3.6]],
  [[0,.045,-.65],[-2.7,.045,-.65],[-2.7,.045,-2.3],[-4.7,.045,-2.3]]
 ];
 let colors=['#a48af3','#eab86e','#69a9f5','#80c992'];
 paths.forEach((path,j)=>{
  line(path,'#101c2b',5,0);line(path,colors[j],1.35,4);
  for(let k=0;k<3;k++){
   let v=((t*(isRunning()?.24:.07)+k/3+j*.09)%1)*(path.length-1),i=Math.min(path.length-2,Math.floor(v)),f=v-i;
   let p=path[i].map((n,h)=>n+(path[i+1][h]-n)*f);p[1]+=.035;
   let q=project(p);context.save();context.fillStyle=colors[j];context.shadowColor=colors[j];context.shadowBlur=12;context.beginPath();context.arc(q[0],q[1],2.3,0,Math.PI*2);context.fill();context.restore();
  }
 });
}
function core(t: number){
 let x=0,z=-.65;
 drum(x,.01,z,1.55,.19,'#304a5d');drum(x,.20,z,1.34,.16,'#253b4d');
 ring(x,.37,z,1.27,1.06,'#55b8ad');drum(x,.36,z,.94,.30,'#263e50',8,.78);
 outlineRing(x,.38,z,1.22,'#70e4d2');outlineRing(x,.68,z,.75,'#58cbbf',8,8);
 drum(x,.67,z,.47,.17,'#4b7883',8,.36);
 let bob=Math.sin(t*1.7)*.07,base=1.02+bob,top=3.48+bob,mid=2.30+bob;
 let p=(i: number,r: number,y: number)=>[x+Math.cos(i*Math.PI/3+t*.24)*r,y,z+Math.sin(i*Math.PI/3+t*.24)*r];
 for(let i=0;i<6;i++){
  face([p(i,.58,mid),p(i+1,.58,mid),p(i,.01,top)],i%2?'#64ddcf':'#3d9f9e',1.2);
  face([p(i,.58,mid),p(i+1,.58,mid),p(i,.01,base)],i%2?'#338d8c':'#50b7af');
 }
 line([p(0,.58,mid),p(0,.01,top)],'#affff1',1.4,10);
 outlineRing(x,1.03+bob,z,.61,'#65d8c9',12,8);
 // Floating orbital data panes.
 for(let side of [-1,1]){
  let xx=side*1.05,yy=1.60+Math.sin(t*1.4+side)*.04,zz=z-.15;
  box(xx,yy,zz,.40,.63,.055,'#254e59');
  for(let k=0;k<3;k++)line([[xx-.14,yy+.16+k*.15,zz+.033],[xx+.08,yy+.16+k*.15,zz+.033]],'#75e6d4',1.1,3);
 }
 if(isRunning())outlineRing(x,.43,z,1.48+Math.sin(t*3)*.045,'#8affde',8,12);
}
function chatStation(t: number){
 let x=-4.4,z=2.1;
 drum(x,.01,z,1.02,.17,'#3c3b5d');drum(x,.18,z,.83,.12,'#343553');
 outlineRing(x,.31,z,.79,'#b29bff',8,9);
 box(x,.31,z,.55,.20,.5,'#50486e');
 let y=.60+Math.sin(t*1.6)*.045;
 box(x,y,z,.98,.72,.22,'#7467aa');
 box(x-.28,y-.17,z,.23,.21,.19,'#7467aa');
 box(x,y+.09,z+.119,.78,.53,.025,'#40385f');
 for(let k=-1;k<=1;k++)box(x+k*.21,y+.29,z+.15,.10,.10,.035,'#d1c1ff');
}
function terminalStation(){
 let x=4.35,z=2.1;
 box(x,.01,z,1.95,.14,1.48,'#3e3b36');box(x,.15,z,1.73,.10,1.28,'#4c463b');
 line([[x-.88,.26,z+.62],[x+.88,.26,z+.62],[x+.88,.26,z-.62]],'#e6ac62',1.4,7);
 box(x,.26,z,.78,.52,.67,'#394352');box(x,.77,z,1.55,.12,.95,'#46505a');
 box(x,.88,z-.22,1.26,.87,.15,'#465463');
 box(x,.98,z-.132,1.06,.62,.025,'#233d45');
 line([[x-.41,1.43,z-.11],[x-.24,1.31,z-.11],[x-.41,1.20,z-.11]],'#ffd18c',2,6);
 line([[x-.12,1.19,z-.11],[x+.16,1.19,z-.11]],'#ffd18c',2,6);
 box(x,.90,z+.24,.95,.035,.29,'#2b3541');
 for(let k=-3;k<=3;k++)box(x+k*.12,.938,z+.24,.07,.018,.16,'#66717b');
}
function eventStation(){
 let x=3.5,z=-3.6;
 drum(x,.01,z,.83,.18,'#2b415b');outlineRing(x,.20,z,.72,'#78b5ff',8,7);
 box(x,.21,z,.85,.23,.80,'#334a67');
 for(let i=0;i<3;i++){
  box(x,.47+i*.37,z,.66,.29,.61,'#39516b');
  box(x-.17,.55+i*.37,z+.31,.12,.08,.025,'#89baff');
 }
}
function fileStation(){
 let x=-4.7,z=-2.3;
 box(x,.01,z,1.65,.15,1.30,'#344b42');box(x,.16,z,1.42,.12,1.12,'#385447');
 line([[x-.68,.29,z+.53],[x+.68,.29,z+.53]],'#8be1a2',1.4,7);
 box(x-.26,.31,z-.14,.58,.28,.19,'#62916c');
 box(x,.31,z-.12,1.10,.79,.16,'#568564');
 box(x,.34,z+.11,1.16,.59,.15,'#80b78a');
 line([[x-.42,.83,z+.19],[x+.32,.83,z+.19]],'#c1f0bb',1.1,4);
}
function details(){
 for(let [x,z] of [[-5.9,-3.8],[-2.8,-4.2],[5.8,-1.7]]){
  box(x,0,z,.68,.12,.68,'#34485a');box(x,.12,z,.46,.35,.46,'#2c3c50');
  box(x,.47,z,.40,.06,.40,'#496679');
 }
 for(let x of [-5.9,-5.5,-5.1])box(x,.01,-1.5,.12,.035,.56,'#344b5b');
}
function drawFaces(){
 faces.sort((a,b)=>a.d-b.d);
 for(const f of faces){
  const p=firstPerson?clipPolygon(f.pts.map(cameraSpace)).map(screen):f.pts.map(project);
  if(p.length<3)continue;
  context.beginPath();context.moveTo(p[0][0],p[0][1]);
  for(let i=1;i<p.length;i++)context.lineTo(p[i][0],p[i][1]);
  context.closePath();context.fillStyle=f.color;context.fill();context.strokeStyle=f.color;context.lineWidth=.55;context.stroke();
 }
}
function drawLines(){
 for(const l of lines){
  context.save();context.beginPath();
  if(firstPerson){
   const pts=l.pts.map(cameraSpace);
   for(let i=1;i<pts.length;i++){
    let a=pts[i-1],b=pts[i];
    if(a[2]<near&&b[2]<near)continue;
    if(a[2]<near)a=nearIntersection(a,b);
    if(b[2]<near)b=nearIntersection(b,a);
    const p=screen(a),q=screen(b);context.moveTo(p[0],p[1]);context.lineTo(q[0],q[1]);
   }
  } else {
   const p=l.pts.map(project);context.moveTo(p[0][0],p[0][1]);
   for(let i=1;i<p.length;i++)context.lineTo(p[i][0],p[i][1]);
  }
  context.strokeStyle=l.color;context.lineWidth=l.width;context.lineJoin='round';
  if(l.glow){context.shadowColor=l.color;context.shadowBlur=l.glow}context.stroke();context.restore();
 }
}
function render(ms: number){
 if(demoStart!==null){
  const progress=Math.min(1,(ms-demoStart)/12000);
  const smooth=(n:number)=>{const v=Math.max(0,Math.min(1,n));return v*v*(3-2*v)};
  angle=Math.PI*2*smooth(progress/.42);
  elevation=.645+.75*Math.sin(Math.PI*smooth((progress-.35)/.33));
  roll=.65*Math.sin(Math.PI*2*smooth((progress-.65)/.35));
  if(progress===1)demoStart=null;
 }
 let t=ms*.001;const rect=cv.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);
 W=rect.width;H=rect.height;if(!W||!H){schedule();return}
 if(cv.width!==Math.round(W*dpr)||cv.height!==Math.round(H*dpr)){cv.width=Math.round(W*dpr);cv.height=Math.round(H*dpr)}
 context.setTransform(dpr,0,0,dpr,0,0);context.clearRect(0,0,W,H);
 const view=getView();
 const dt=Math.min(.05,Math.max(0,(ms-lastFrame)/1000));lastFrame=ms;
 const easing=1-Math.exp(-dt*3.5);
 firstPerson=!!view.firstPerson;
 if(firstPerson){
  const s=stationDefs.find(s=>s.target===view.target)||stationDefs[0];
  const desiredEye=[s.x,1.7,s.z+3.8];
  const desiredAim=[s.x,s.target==='agent'?1.75:.85,s.z];
  eye=eye.map((v,i)=>v+(desiredEye[i]-v)*easing);
  aim=aim.map((v,i)=>v+(desiredAim[i]-v)*easing);
  forward=unit(subtract(aim,eye));right=unit(cross(forward,[0,1,0]));upAxis=unit(cross(right,forward));
 }
 cameraZoom+=((view.focus?1.18:1)-cameraZoom)*easing;
 scale=Math.min(W/22.8,H/12.1)*zoom*cameraZoom;cx=W*.50;cy=H*.51;
 const station=stationDefs.find(s=>s.target===view.target);
 let desiredX=0,desiredY=0;
 if(view.focus && station){
  const [u,v]=projectedOffset([station.x,0,station.z]);
  desiredX=-u*.48;desiredY=-v*.48;
 }
 cameraX+=(desiredX-cameraX)*easing;cameraY+=(desiredY-cameraY)*easing;
 if(firstPerson){
  const sky=context.createLinearGradient(0,0,0,H);
  sky.addColorStop(0,'#101d31');sky.addColorStop(.52,'#29475b');sky.addColorStop(1,'#142331');
  context.fillStyle=sky;context.fillRect(0,0,W,H);
 }
 for(let i=0;i<45;i++){let x=rnd(i,2)*W,y=rnd(i,8)*H;context.fillStyle=rgba('#8bb3cc',.12+rnd(i,4)*.2);context.fillRect(x,y,1.3,1.3)}
 let glow=context.createRadialGradient(cx,cy,0,cx,cy,Math.max(1,scale*7));glow.addColorStop(0,'#4dc9c315');glow.addColorStop(1,'#4dc9c300');context.fillStyle=glow;context.fillRect(0,0,W,H);
 faces=[];lines=[];floorWorld();drawFaces();faces=[];lines=[];
 routes(t);drawLines();lines=[];
 core(t);chatStation(t);terminalStation();eventStation();fileStation();details();
 if(view.active){
  const s=stationDefs.find(station=>station.target===view.target);
  if(s&&s.target!=='agent')outlineRing(s.x,.055,s.z,1.12+Math.sin(t*4)*.06,s.color,8,12);
 }
 drawFaces();drawLines();
 for(const s of stationDefs){
  let p=project([s.x,.04,s.z]);let offset=s.target==='agent'?13:10;
  position(s.target,p[0],p[1]+offset);
 }
 schedule();
}
schedule();

return {
 demo() { demoStart=performance.now(); },
 stopDemo() { demoStart=null; },
 reset() { demoStart=null;angle=0;elevation=.645;roll=0;zoom=1;cameraX=0;cameraY=0;cameraZoom=1;eye=[0,1.7,3.15];aim=[0,1.75,-.65]; },
 dispose() {
  disposed=true;cancelAnimationFrame(animation);
  cv.removeEventListener('pointerdown',down);cv.removeEventListener('pointermove',move);
  cv.removeEventListener('pointerup',up);cv.removeEventListener('pointercancel',up);
  cv.removeEventListener('wheel',wheel);
 }
};
}
