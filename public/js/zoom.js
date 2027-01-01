// Transform only the display. Pointer coordinates use the transformed canvas rect.
window.installZoom = ed => {
  const canvas=ed.canvas, frame=canvas.parentElement;
  const zoom=document.getElementById('zoomToggle'),pan=document.getElementById('panToggle');
  const pointers=new Map();
  let scale=1,x=0,y=0,moving=false,gesture=false,before,redo;
  function render(){
    x=Math.min(0,Math.max(x,canvas.clientWidth*(1-scale)));
    y=Math.min(0,Math.max(y,canvas.clientHeight*(1-scale)));
    canvas.style.transform=`translate(${x}px,${y}px) scale(${scale})`;
    zoom.textContent=Number(scale.toFixed(1))+'×';
    pan.hidden=scale===1;if(pan.hidden)moving=false;
    pan.setAttribute('aria-pressed',String(moving));pan.textContent=moving?'Draw':'Pan';
  }
  function change(target,a,b){
    const next=Math.min(4,Math.max(1,target));
    x=b.x-(a.x-x)*next/scale;y=b.y-(a.y-y)*next/scale;scale=next;render();
  }
  zoom.onclick=()=>{const center={x:canvas.clientWidth/2,y:canvas.clientHeight/2};change(scale<2?2:scale<4?4:1,center,center);};
  pan.onclick=()=>{moving=!moving;render();};
  const point=e=>{const r=frame.getBoundingClientRect();return {x:e.clientX-r.left-frame.clientLeft,y:e.clientY-r.top-frame.clientTop};};
  function geometry(){
    const [a,b=a]=pointers.values();return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  canvas.addEventListener('wheel',e=>{e.preventDefault();const p=point(e);change(scale*Math.exp(-e.deltaY*.002),p,p);},{passive:false});
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0)return;
    if(!pointers.size){before=ed.strokes.length;redo=ed.redoStack.slice();gesture=moving;}
    pointers.set(e.pointerId,point(e));canvas.setPointerCapture(e.pointerId);
    if(pointers.size===2 && !gesture){
      gesture=true;ed.drawing=false;ed.pointerId=null;
      ed.strokes.length=before;ed.redoStack=redo;ed.redraw();ed.saveSoon();ed.refresh();
    }
    if(gesture)e.stopImmediatePropagation();
  },true);
  canvas.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    const a=geometry();pointers.set(e.pointerId,point(e));
    if(!gesture)return;
    const b=geometry();change(scale*b.d/a.d,a,b);e.stopImmediatePropagation();
  },true);
  for(const name of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(name,e=>{
    if(!pointers.delete(e.pointerId))return;
    if(gesture)e.stopImmediatePropagation();
    if(!pointers.size)gesture=false;
  },true);
  render();
};
