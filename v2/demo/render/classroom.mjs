import * as THREE from 'three';

// Shared, entirely generated blackboards. The notices tell a small part
// of the evacuation story without naming any teacher or pupil.
export function chalkLesson(index){
  const canvas=document.createElement('canvas');
  canvas.width=768;canvas.height=384;
  const c=canvas.getContext('2d');
  c.fillStyle='#214d44';c.fillRect(0,0,768,384);
  let seed=127+index;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  c.fillStyle='rgba(236,245,219,.022)';
  for(let i=0;i<220;i++){
    c.beginPath();c.ellipse(768*random(),384*random(),8+random()*84,random()*7,random()-.5,0,2*Math.PI);c.fill();
  }
  const lines=[
    ['Sciences  /  L’eau','1. Évaporation','2. Condensation','3. Précipitations','Remplir les gourdes'],
    ['Géométrie','AB = 4 cm','BC = 3 cm','AC = ?','Départ dans la cour'],
    ['Repérage','Suivre la flèche','Rester ensemble','Attendre le signal','Dernier appel  ·  17 h'],
  ][index];
  const chalk='#eee7d0',yellow='#ffdb83',blue='#89d8ee';
  function stroke(points,color=chalk,w=3){
    c.strokeStyle=color;c.lineWidth=w;c.lineJoin=c.lineCap='round';c.beginPath();
    for(const [x,y] of points)c.lineTo(x,y);
    c.stroke();
  }
  function text(str,x,y,size,color=chalk){
    c.fillStyle=color;c.font='italic '+size+'px "Chalkboard SE", "Comic Sans MS", cursive';
    c.save();c.translate(x,y);c.rotate(-.015);c.fillText(str,0,0,654);c.restore();
  }
  text(lines[0],42,62,43,yellow);
  stroke([[40,78],[225,74],[354,75]],yellow);
  for(let j=1;j<=3;j++)text(lines[j],53+j*3,98+j*51,33);
  stroke([[30,299],[413,294],[733,298]],blue,2);
  text(lines[4],61,353,39,yellow);
  if(index===0){
    c.strokeStyle=chalk;c.lineWidth=4;c.beginPath();c.moveTo(506,133);
    c.bezierCurveTo(442,121,488,64,533,83);c.bezierCurveTo(549,23,634,43,634,82);
    c.bezierCurveTo(701,64,716,146,656,136);c.closePath();c.stroke();
    for(let i=0;i<6;i++)stroke([[515+i*28,155],[505+i*28,179]],blue);
    for(let i=0;i<2;i++)stroke(Array.from({length:38},(_,k)=>[477+k*6,232+6*Math.sin(k*.61)+i*17]),blue);
    stroke([[440,214],[447,111],[429,137],[447,111],[458,138]],yellow);
  }else if(index===1){
    stroke([[467,75],[467,243],[682,243],[467,75]],blue,4);
    stroke([[467,224],[486,224],[486,243]]);
    for(const [ch,x,y] of [['C',438,75],['B',436,268],['A',690,257]])text(ch,x,y,32);
  }else{
    stroke([[463,236],[500,211],[560,215],[565,136],[664,97],[648,125],[664,97],[633,89]],yellow,6);
    for(const [x,y] of [[455,129],[514,62],[626,193]])stroke([[x,y],[x+54,y],[x+54,y+41],[x,y+41],[x,y]],blue);
  }
  // Keep the canvas on the drawing side. Reading it back stalls the
  // renderer on the very frame where the player enters the school.
  c.fillStyle='rgba(25,57,51,.24)';
  for(let i=0;i<700;i++)c.fillRect(768*random(),384*random(),1+random()*5,1.3);
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({map,roughness:.96});
}
