import * as THREE from 'three';
import { MAKKAH_HARAM } from '../../src/generation/landmarks/catalog.ts';

const { gate, kaaba, matafRadius } = MAKKAH_HARAM;
const floorY = .045;
const marble = 0xe1ded4, marbleTrim = 0xf2eee2, marbleShade = 0xc5c0b6;
const oldStone = 0xc5ac8e, oldTrim = 0xe4d3b4, recess = 0x35373a;
const brass = 0xb88943, gold = 0xd4ab60, brightGold = 0xe6ca88;
const vector = (x,y,z) => new THREE.Vector3(x,y,z);

// The principal southern gallery leaves the mapped King Abdul Aziz gate open.
const gateLeft = gate.x-gate.width/2, gateRight = gate.x+gate.width/2;
const gateDepth=8.8, gatePillarWidth=3.3, gateHeight=19.8;
function rectangularWing(box,height,faceEdges,stone) {
  const [w,n,e,s]=box;
  return {outline:[[w,n],[e,n],[e,s],[w,s]],solids:[box],height,faceEdges,stone};
}

const wings = [
  {
    outline:[[-207,93],[-154,93],[-154,81],[gateLeft,81],[gateLeft,162],[-151,162],[-151,151],
      [-192,151],[-192,146],[-207,146]],
    solids:[[-207,93,-192,146],[-192,93,-154,151],[-154,81,-151,151],[-151,81,gateLeft,162]],
    height:25,faceEdges:[4,6,8,9],stone:oldStone,
  },
  {
    outline:[[gateRight,81],[74,81],[74,89],[145,89],[145,121],[115,121],[115,145],[84,145],
      [84,162],[gateRight,162]],
    solids:[[gateRight,81,74,162],[74,89,84,162],[84,89,115,145],[115,89,145,121]],
    height:25,faceEdges:[3,4,5,6,7,8],stone:oldStone,
  },
  rectangularWing([-159,-101,-79,81],25,[3],marbleShade),
  {
    outline:[[100,-179],[148,-179],[148,-151],[159,-151],[159,81],[74,81],[74,-101],[100,-101]],
    solids:[[100,-179,148,-151],[100,-151,159,-101],[74,-101,159,81]],
    height:29,faceEdges:[1,3],stone:marbleShade,
  },
  rectangularWing([-212,-247,99,-102],35,[0,3],marble),
  rectangularWing([-139,-310,59,-248],43,[0,3],marble),
  rectangularWing([-204,34,-161,93],27,[3],marbleShade),
];
const minarets = [
  [gate.x-22,155,89], [gate.x+22,155,89],
  [-188,116,84], [-188,51,84],
  [123,117,83], [145,66,83],
  [148,-88,96], [123,-166,96],
  [-187,-157,108], [-194,-224,108],
  [-114,-292,139], [30,-292,139], [-56,-242,113],
];
const arcadeCourt = [
  [gateLeft,65],[-54,65],[-72,41],[-73,-21],[-62,-51],[-27,-64],
  [12,-67],[46,-56],[67,-35],[68,3],[59,44],[40,66],[gateRight,65],
];
const courtBayWidth=8.4;
const courtPiers=arcadeCourt.slice(0,-1).flatMap(([x,z],i)=>{
  const [endX,endZ]=arcadeCourt[i+1],dx=endX-x,dz=endZ-z;
  const bays=Math.max(1,Math.round(Math.hypot(dx,dz)/courtBayWidth));
  return Array.from({length:bays},(_,j)=>[x+dx*j/bays,z+dz*j/bays]);
}).concat([arcadeCourt.at(-1)]);

const yaw = ([x,z], rotation=kaaba.rotation) => {
  const c=Math.cos(rotation), s=Math.sin(rotation);
  return [c*x+s*z,-s*x+c*z];
};
const hijrPoint = angle => [6.4*Math.cos(angle),-kaaba.depth/2-1.8-6.15*Math.sin(angle)];
const rectObstacle = (x,z,width,depth,height,rotation=0) => ({x,z,width,depth,height,rotation});
const hijrObstacles = Array.from({length:10},(_,i)=>{
  const [ax,az]=yaw(hijrPoint(i*Math.PI/10)),[bx,bz]=yaw(hijrPoint((i+1)*Math.PI/10));
  return rectObstacle((ax+bx)/2,(az+bz)/2,.93,Math.hypot(bx-ax,bz-az)+.1,1.34,Math.atan2(bx-ax,bz-az));
});
const wingSolids=wings.flatMap(({solids,height})=>solids.map(box=>({box,height})));
export const haramObstacles = [
  rectObstacle(0,0,kaaba.width+.75,kaaba.depth+.75,kaaba.height,kaaba.rotation),
  rectObstacle(17,-7,2.35,2.35,2.5),
  ...hijrObstacles,
  ...wingSolids.map(({box:[w,n,e,s],height})=>rectObstacle((w+e)/2,(n+s)/2,e-w,s-n,height)),
  rectObstacle(gateLeft-gatePillarWidth/2,gate.z,gatePillarWidth,gateDepth,gateHeight),
  rectObstacle(gateRight+gatePillarWidth/2,gate.z,gatePillarWidth,gateDepth,gateHeight),
  ...minarets.filter(([x,z])=>wingSolids.every(({box:[w,n,e,s]})=>x<=w+3.5||x>=e-3.5||z<=n+3.5||z>=s-3.5))
    .map(([x,z,height])=>rectObstacle(x,z,6.5,6.5,height)),
  ...courtPiers.map(([x,z])=>rectObstacle(x,z,1.18,1.18,4.0)),
];

function trace(path,points) {
  const [[x,z],...rest]=points;
  path.moveTo(x,-z);
  for (const [u,v] of rest) path.lineTo(u,-v);
  path.closePath();
  return path;
}

function slab(g,points,bottom,thickness,color,holes=[]) {
  const shape=trace(new THREE.Shape(),points);
  shape.holes=holes.map(ring=>trace(new THREE.Path(),ring));
  const geometry=thickness>0?new THREE.ExtrudeGeometry(shape,{depth:thickness,bevelEnabled:false}):new THREE.ShapeGeometry(shape);
  g.add(geometry.rotateX(-Math.PI/2).translate(0,bottom,0),color);
}

function cylinder(g,x,y,z,top,bottom,height,color,sides) {
  g.add(new THREE.CylinderGeometry(top,bottom,height,sides).translate(x,y,z),color);
}

const rectangle = (w,n,e,s) => [[w,n],[e,n],[e,s],[w,s]];
const circle = (radius,vertices) => Array.from({length:vertices},(_,i)=>{
  const angle=2*Math.PI*i/vertices;
  return [radius*Math.cos(angle),radius*Math.sin(angle)];
});

function clipFloorTile(points,axis,edge,sign) {
  const clipped=[];
  for (let i=0;i<points.length;i++) {
    const a=points[i], b=points[(i+1)%points.length];
    const insideA=(a[axis]-edge)*sign>=0,insideB=(b[axis]-edge)*sign>=0;
    if (insideA) clipped.push(a);
    if (insideA===insideB) continue;
    const t=(edge-a[axis])/(b[axis]-a[axis]);
    clipped.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);
  }
  return clipped;
}

function pavedCourt(g,near) {
  const [w,,e,s]=MAKKAH_HARAM.apron;
  const site=MAKKAH_HARAM.outline;
  const southEdge=Math.max(...site.map(point=>point[1]));
  const court=site.flatMap(([x,z],i)=>z===southEdge&&site[(i+1)%site.length][1]===southEdge
    ? [[x,z],[e,z],[e,s],[w,s],[w,z]] : [[x,z]]);
  const vertices=near?96:48, rim=circle(matafRadius,vertices), inner=circle(matafRadius-.64,vertices);
  const routeWest=gateLeft+.66,routeEast=gateRight-.66,routeStart=matafRadius+2,routeEnd=s-2;
  // Coplanar tessellation makes the courtyard and approach legible without layered decals.
  slab(g,court,-1.2,1.2+floorY,marble,[rim,rectangle(routeWest,routeStart,routeEast,routeEnd)]);
  slab(g,rim,floorY,0,0xd4ccc0,[inner]);
  for (const [x,xx,color] of [[routeWest,routeWest+.45,oldTrim],[routeWest+.45,routeEast-.45,0xeeeae0],
    [routeEast-.45,routeEast,oldTrim]]) {
    slab(g,rectangle(x,routeStart,xx,routeEnd),floorY,0,color);
  }
  const tileSize=near?3.2:7.5,tilesPerSide=Math.ceil(matafRadius/tileSize);
  const buffers=[[],[],[]];
  for (let j=-tilesPerSide;j<tilesPerSide;j++) {
    for (let i=-tilesPerSide;i<tilesPerSide;i++) {
      const x=i*tileSize,z=j*tileSize;
      let points=clipFloorTile(inner,0,x,1);
      points=clipFloorTile(points,0,x+tileSize,-1);
      points=clipFloorTile(points,1,z,1);
      points=clipFloorTile(points,1,z+tileSize,-1);
      if (points.length<3) continue;
      const group=((Math.imul(i,7907)^Math.imul(j,9689))>>>0)%buffers.length;
      const [a,b]=points[0];
      for (let k=1;k+1<points.length;k++) {
        const [cx,cz]=points[k+1],[dx,dz]=points[k];
        buffers[group].push(a,floorY,b,cx,floorY,cz,dx,floorY,dz);
      }
    }
  }
  for (const [i,positions] of buffers.entries()) {
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    g.add(geometry,[0xf2f0e8,0xeeece3,0xf4f2e9][i]);
  }
}

function kaabaModel(g,near) {
  const w=kaaba.width,d=kaaba.depth,h=kaaba.height;
  const cloth=0x17151a, folds=0x211f24, deepCloth=0x100f15;
  const add=(geometry,color)=>g.add(geometry.rotateY(kaaba.rotation),color);
  const box=(x,y,z,wx,hy,dz,color)=>add(new THREE.BoxGeometry(wx,hy,dz).translate(x,y,z),color);
  box(0,.105,0,w+.78,.21,d+.78,marbleShade);
  box(0,.27,0,w+.42,.14,d+.42,marbleTrim);
  box(0,.90,0,w,1.25,d,0x696363);
  box(0,(h+1.08)/2,0,w+.035,h-1.08,d+.035,cloth);
  box(0,h-.04,0,w+.056,.10,d+.056,deepCloth);
  box(0,9.60,0,w+.062,.66,d+.062,brass);
  for (const y of [9.29,9.91]) box(0,y,0,w+.095,.055,d+.095,brightGold);
  if (near) {
    for (const side of [-1,1]) {
      for (let i=1;i<22;i++) {
        const x=-w/2+i*w/22, z=-d/2+i*d/22;
        box(x,5.18,side*(d/2+.026),.019,7.98,.018,i%4===0?folds:deepCloth);
        box(side*(w/2+.026),5.18,z,.018,7.98,.019,i%4===0?folds:deepCloth);
      }
      for (const hside of [[w,d,true],[d,w,false]]) {
        const [span,offset,acrossX]=hside;
        for (let i=0;i<8;i++) {
          const p=(i-3.5)*(span/9);
          if (acrossX) {
            box(p,9.60,side*(offset/2+.041),span/16,.17,.025,gold);
            box(p,8.50,side*(offset/2+.035),.40,.37,.026,brass);
          } else {
            box(side*(offset/2+.041),9.60,p,.025,.17,span/16,gold);
            box(side*(offset/2+.035),8.50,p,.026,.37,.40,brass);
          }
        }
      }
    }
  }
  const doorZ=d*.24;
  box(w/2+.048,4.48,doorZ,.10,5.2,2.74,deepCloth);
  box(w/2+.078,3.72,doorZ,.13,3.16,1.85,brass);
  box(w/2+.148,3.72,doorZ,.095,2.97,1.65,gold);
  for (const x of [-.43,.43]) for (const y of [2.8,3.72,4.63]) {
    box(w/2+.205,y,doorZ+x,.04,.59,.64,brightGold);
    if (near) box(w/2+.234,y,doorZ+x,.025,.43,.48,0xb47932);
  }
  box(w/2+.15,2.12,doorZ,.34,.20,2.25,marbleTrim);
  box(0,h-.26,-d/2-.32,.34,.27,.75,gold);
  for (const [color,scale] of [[0xb9bdbe,[.235,.28,.22]],[0x242027,[.178,.208,.18]]]) {
    const geometry=new THREE.SphereGeometry(1,near?12:8,near?9:6).scale(...scale).translate(w/2+.02,1.52,d/2+.10);
    add(geometry,color);
  }
  for (let i=0,n=near?28:14;i<n;i++) {
    const [x,z]=yaw(hijrPoint(i*Math.PI/n)),[xx,zz]=yaw(hijrPoint((i+1)*Math.PI/n));
    g.chord(vector(x,.63,z),vector(xx,.63,zz),.89,1.26,oldTrim);
    g.chord(vector(x,1.28,z),vector(xx,1.28,zz),.98,.15,marbleTrim);
    g.chord(vector(x,.11,z),vector(xx,.11,zz),1.02,.18,marbleShade);
  }
  // The small gilded enclosure of Maqam Ibrahim is separate from the Kaaba.
  cylinder(g,17,.12,-7,1.24,1.35,.24,oldTrim,8);
  cylinder(g,17,.39,-7,1.10,1.22,.32,brass,8);
  cylinder(g,17,1.13,-7,.98,.98,1.22,0x92744b,8);
  for (let i=0;i<8;i++) {
    const a=(i+.5)*Math.PI/4,r=.97;
    cylinder(g,17+r*Math.cos(a),1.14,-7+r*Math.sin(a),.054,.054,1.24,brightGold,near?8:5);
  }
  cylinder(g,17,1.78,-7,1.02,1.09,.19,gold,8);
  g.add(new THREE.SphereGeometry(1,near?16:8,near?9:5,0,Math.PI*2,0,Math.PI/2)
    .scale(1.07,.67,1.07).translate(17,1.86,-7),gold);
  cylinder(g,17,2.58,-7,.023,.075,.20,brightGold,8);
}

function arch(g,x,z,y,span,rise,thickness,depth,bearing,face,trim,near,facade=false) {
  const steps=near?8:5, rx=span/2;
  function band(inner,outer,offset,sideWalls,color) {
    const positions=[];
    const point=(index,width,side)=>{
      const a=index*Math.PI/steps;
      return [(rx+width)*Math.cos(a),(rise+width)*Math.sin(a),side*(depth/2+offset)];
    };
    const quad=(a,b,c,d)=>positions.push(...a,...b,...c,...a,...c,...d);
    for (let i=0;i<steps;i++) {
      const innerA=point(i,inner,1),innerB=point(i+1,inner,1);
      const outerA=point(i,outer,1),outerB=point(i+1,outer,1);
      quad(innerA,outerA,outerB,innerB);
      if (facade) continue;
      const innerBackA=point(i,inner,-1),innerBackB=point(i+1,inner,-1);
      const outerBackA=point(i,outer,-1),outerBackB=point(i+1,outer,-1);
      quad(innerBackB,outerBackB,outerBackA,innerBackA);
      if (!sideWalls) continue;
      quad(innerA,innerB,innerBackB,innerBackA);
      quad(outerBackA,outerBackB,outerB,outerA);
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    g.add(geometry.rotateY(bearing).translate(x,y,z),color);
  }
  band(0,thickness,0,true,face);
  if (near) band(thickness*.46,thickness*.77,.014,false,trim);
}

function arcade(g,from,to,level,bayWidth,storey,depth,stone,trim,near,facade=false,lastPier=true) {
  const [x,z]=from,[xx,zz]=to,dx=xx-x,dz=zz-z;
  const length=Math.hypot(dx,dz),bays=Math.max(1,Math.round(length/bayWidth)),step=length/bays;
  const angle=Math.atan2(-dz,dx),at=t=>[x+dx*t,z+dz*t];
  const pier=storey*.102,y=storey*.54;
  for (let i=0;i<bays+Number(lastPier);i++) {
    const [px,pz]=at(i/bays);
    if (facade) {
      g.add(new THREE.BoxGeometry(pier*1.46,y,depth+.05).rotateY(angle).translate(px,level+y*.5,pz),stone);
    } else if (near) {
      cylinder(g,px,level+y*.50,pz,pier*.70,pier*.82,y,stone,8);
      g.box(px,level+.13,pz,pier*2,.26,pier*2,trim);
      g.box(px,level+y-.14,pz,pier*1.87,.38,pier*1.87,trim);
    } else cylinder(g,px,level+y*.50,pz,pier*.79,pier*.86,y,stone,6);
    if (i===bays) continue;
    const [a,b]=at((i+.50)/bays);
    arch(g,a,b,level+y,step-pier*1.45,storey*.31,storey*.092,depth,angle,stone,trim,near,facade);
  }
  g.chord(vector(x,level+storey+.06,z),vector(xx,level+storey+.06,zz),depth+.27,.38,trim);
}

function courtArcades(g,near) {
  const upper=arcadeCourt.map(([x,z],i)=>{
    const length=Math.hypot(x,z);
    const edgeX=i===0||i===arcadeCourt.length-1?x:Math.max(-78.6,Math.min(73.6,x+13*x/length));
    return [edgeX,Math.min(80.7,z+13*z/length)];
  });
  // Build each terrace as one connected slab around the courtyard.
  const band=[...arcadeCourt,...[...upper].reverse()];
  slab(g,band,7.25,.42,oldTrim);
  slab(g,band,14.9,.55,marbleTrim);
  for (let i=0;i<arcadeCourt.length-1;i++) {
    const a=arcadeCourt[i],b=arcadeCourt[i+1];
    const lastPier=i===arcadeCourt.length-2;
    arcade(g,a,b,floorY,courtBayWidth,7.2,1.05,oldStone,oldTrim,near,false,lastPier);
    arcade(g,upper[i],upper[i+1],7.67,10,7.02,1.2,marbleShade,marbleTrim,near,false,lastPier);
    const [x,z]=a,[xx,zz]=b;
    g.chord(vector(x,15.84,z),vector(xx,15.84,zz),.79,.93,marbleShade);
    if (near) {
      const n=Math.max(1,Math.round(Math.hypot(xx-x,zz-z)/3));
      for (let j=0;j<n;j++) {
        const t=(j+.5)/n;
        g.box(x+(xx-x)*t,16.38,z+(zz-z)*t,.61,.42,.61,marbleTrim);
      }
    }
  }
}

function wingModel(g,{outline,height,faceEdges,stone},near) {
  // One shell and roof per wing, even where its footprint steps back.
  slab(g,outline,-.2,height+.2,stone);
  slab(g,outline,height,.45,0xe9e5db);
  const stories=Math.min(4,Math.floor(height/6.3)), size=(height-3.1)/stories;
  for (const face of faceEdges) {
    const [startX,startZ]=outline[(face+1)%outline.length],[endX,endZ]=outline[face];
    const length=Math.hypot(endX-startX,endZ-startZ);
    const dx=(endX-startX)/length, dz=(endZ-startZ)/length;
    const a=[startX+1.2*dx-.37*dz,startZ+1.2*dz+.37*dx];
    const b=[endX-1.2*dx-.37*dz,endZ-1.2*dz+.37*dx];
    const [fromX,fromZ]=a,[toX,toZ]=b;
    g.chord(vector(fromX,height+.82,fromZ),vector(toX,height+.82,toZ),.72,.82,marbleShade);
    for (let i=0;i<stories;i++) {
      const floor=1.45+i*size;
      g.chord(vector(fromX,floor+size*.43,fromZ),vector(toX,floor+size*.43,toZ),.23,size*.76,i%2?0x565251:recess);
      arcade(g,a,b,floor,near?8.9:14.5,size*.85,.60,i===0?stone:marbleShade,marbleTrim,near,true);
    }
  }
}

function gateModel(g,near) {
  const {x,z,width}=gate;
  const spring=6.8,rise=5.9,half=width/2,outer=half+gatePillarWidth;
  const shape=new THREE.Shape();
  shape.moveTo(-outer,-.08);
  shape.lineTo(-half,-.08);
  shape.lineTo(-half,spring);
  for (let i=1,steps=near?18:10;i<=steps;i++) {
    const angle=Math.PI*(1-i/steps);
    shape.lineTo(half*Math.cos(angle),spring+rise*Math.sin(angle));
  }
  shape.lineTo(half,-.08);
  shape.lineTo(outer,-.08);
  shape.lineTo(outer,gateHeight);
  shape.lineTo(-outer,gateHeight);
  shape.closePath();
  g.add(new THREE.ExtrudeGeometry(shape,{depth:gateDepth,bevelEnabled:false}).translate(x,0,z-gateDepth/2),oldStone);
  arch(g,x,z,spring,width,rise,.88,gateDepth+.12,0,oldTrim,marbleTrim,near);

  // The entrance and the gallery roof share a continuous connection.
  slab(g,[[gateLeft,65],[gateRight,65],[gateRight,z-gateDepth/2],[gateLeft,z-gateDepth/2]],14.9,.55,marbleTrim);
  const bridgeRoof=gateHeight+.15;
  g.box(x,bridgeRoof,z,2*outer+.55,.30,gateDepth+.36,marbleTrim);
  g.box(x,bridgeRoof+.46,z,2*outer+.22,.62,gateDepth+.10,oldTrim);
  for (const side of [-1,1]) {
    const px=x+side*(half+gatePillarWidth/2);
    g.box(px,.49,z,gatePillarWidth+.14,.88,gateDepth+.21,marbleShade);
    g.box(px,6.46,z,gatePillarWidth+.17,.38,gateDepth+.26,marbleTrim);
    g.box(px,17.16,z,gatePillarWidth+.24,.54,gateDepth+.24,marbleTrim);
  }
  if (near) {
    for (const facing of [-1,1]) {
      const front=z+facing*(gateDepth*.5+.06);
      g.box(x,15.0,front,2*outer-.48,.23,.15,brass);
      g.box(x,18.45,front,2*outer-.48,.19,.15,brightGold);
      for (let i=-4;i<=4;i++) g.box(x+i*1.3,16.55,front,.82,.89,.15,marbleShade);
    }
  }
}

function minaret(g,x,z,height,near) {
  const scale=height/89,sides=near?12:8;
  const column=(bottom,top,r1,r2,color,facets=sides)=>
    cylinder(g,x,(bottom+top)*scale/2,z,r2,r1,(top-bottom)*scale,color,facets);
  g.box(x,4.35,z,6.5,8.7,6.5,marbleShade);
  g.box(x,8.89,z,6.85,.56,6.85,marbleTrim);
  column(9.17/scale,13.8,3.15,2.28,oldTrim,8);
  column(13.8,43.8,2.22,1.84,marble);
  column(43.8,45.5,1.87,3.15,oldTrim);
  column(45.5,46.55,3.14,3.14,marbleTrim);
  column(46.55,47.51,3.14,2.76,oldTrim);
  column(47.51,64.8,1.55,1.44,marble);
  column(64.8,66.1,1.44,2.51,oldTrim);
  column(66.1,67.15,2.51,2.47,marbleTrim);
  column(67.15,73.5,1.41,1.22,marble);
  column(73.5,78.4,1.32,1.04,0x4f7170);
  column(78.4,85.6,1.06,.20,0x738385);
  column(85.6,87.4,.14,.058,gold);
  g.add(new THREE.TorusGeometry(.51*scale,.058,near?7:5,near?17:10,Math.PI*1.53)
    .rotateZ(Math.PI*.27).translate(x,88.4*scale,z),brightGold);
  if (!near) return;
  for (const [level,radius] of [[46.61,2.85],[67.23,2.25]]) {
    for (let i=0;i<12;i++) {
      const a=i*Math.PI/6;
      cylinder(g,x+radius*Math.cos(a),(level+.34)*scale,z+radius*Math.sin(a),.12,.14,.8*scale,marbleTrim,6);
    }
  }
  for (let i=0;i<8;i++) {
    const a=(i+.5)*Math.PI/4,ax=x+1.39*Math.cos(a),az=z+1.39*Math.sin(a);
    g.add(new THREE.BoxGeometry(.53,3.8*scale,.12).rotateY(Math.PI/2-a).translate(ax,70.1*scale,az),recess);
  }
}

function roofPavilions(g,near) {
  const domes = [
    [-106,25.8,120,6.9],[-65,25.8,120,5.8],[38,25.8,116,5.8],[88,25.8,123,6.5],
    [-74,35.8,-205,10.8],[-28,35.8,-205,8.3],[16,35.8,-205,10.0],[-31,43.8,-278,12.2],
  ];
  for (const [x,y,z,r] of domes) {
    cylinder(g,x,y+.32,z,r,r*1.06,.69,marbleShade,near?20:10);
    const dome=new THREE.SphereGeometry(1,near?24:12,near?12:7,0,Math.PI*2,0,Math.PI/2)
      .scale(r,r*.56,r).translate(x,y+.66,z);
    g.add(dome,0xa4ada3);
    cylinder(g,x,y+r*.58+.88,z,.07,.25,r*.20,gold,near?8:5);
  }
}

/** An original, low-poly reconstruction in the site's metre-based local frame. */
export function makkahHaram(g,near) {
  pavedCourt(g,near);
  kaabaModel(g,near);
  for (const wing of wings) wingModel(g,wing,near);
  courtArcades(g,near);
  gateModel(g,near);
  for (const [x,z,height] of minarets) minaret(g,x,z,height,near);
  roofPavilions(g,near);
}
