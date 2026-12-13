import * as THREE from 'three';

// One repeatable, tileable lime-wash sample, in linear light. Store UVs
// in metres so a 20 m party wall doesn't stretch the skirting board.
export function plasterFinish(){
  const n=256,bytes=new Uint8Array(4*n*n);
  let seed=9127;
  const noise=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)-.5;
  const grids=[4,8,32,64].map(w=>({w,grid:Float32Array.from({length:w*w},noise)}));
  // Every octave divides 256, so interpolation weights are exact.
  // Accumulate each octave into one row, preserving noise and blend order.
  const scales=[17,10,9,7];
  const row=new Float64Array(n);
  for(let y=0;y<n;y++){
    for(let x=0;x<n;x++)row[x]=158+noise()*12;
    for(let octave=0;octave<grids.length;octave++){
      const {w,grid}=grids[octave];
      const step=n/w,v=y/step,j=Math.floor(v),t=v-j;
      const top=j*w,bottom=((j+1)%w)*w;
      for(let i=0;i<w;i++){
        const next=(i+1)%w;
        const a=grid[top+i],b=grid[top+next],c=grid[bottom+i],d=grid[bottom+next];
        for(let dx=0;dx<step;dx++){
          const u=dx/step;
          row[i*step+dx]+=((1-t)*((1-u)*a+u*b)+t*((1-u)*c+u*d))*scales[octave];
        }
      }
    }
    for(let x=0;x<n;x++){
      const value=row[x];
      const k=4*(y*n+x);
      bytes[k]=value;
      bytes[k+1]=value*.884;
      bytes[k+2]=value*.727;
      bytes[k+3]=255;
    }
  }
  const map=new THREE.DataTexture(bytes,n,n);
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.generateMipmaps=true;
  map.magFilter=THREE.LinearFilter;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.needsUpdate=true;
  return new THREE.MeshStandardMaterial({map,vertexColors:true,roughness:.92});
}

const lines=[
  ['ÉVACUATION','Point de rassemblement','Fréquence de secours  ·  7'],
  ['EAU COUPÉE','Réserve de pluie sur place','Filtrer avant usage'],
  ['DERNIER CONVOI','Départ avant la nuit','Les clés restent à l’accueil'],
  ['APPEL AUX VOISINS','Deux coups, puis attendre','Fermer derrière soi'],
];
export function noticeMaterial(variant){
  const canvas=document.createElement('canvas');
  canvas.width=384;
  canvas.height=512;
  const c=canvas.getContext('2d');
  c.fillStyle='#ded7bd';
  c.fillRect(0,0,384,512);
  const [title,subtitle,note]=lines[variant];
  c.fillStyle=['#a54130','#385858','#73503a','#8a3c28'][variant];
  c.fillRect(14,32,356,78);
  c.fillStyle='#fff4d8';
  c.textAlign='center';
  c.font='bold 34px sans-serif';
  c.fillText(title,192,83,322);
  c.fillStyle='#383730';
  c.font='bold 23px sans-serif';
  c.fillText(subtitle,192,168,315);
  c.beginPath();
  for(const [x,y] of [[74,248],[215,248],[215,213],[316,281],[215,348],[215,314],[74,314]])c.lineTo(x,y);
  c.fill();
  c.font='italic 22px serif';
  c.fillText(note,192,409,328);
  c.fillRect(34,443,316,3);
  c.fillStyle='#b8aa87';
  for(const x of [22,264])c.fillRect(x,0,100,22);
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({map,roughness:.94});
}
