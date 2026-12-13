import { warmUniforms } from './stream-renderer.mjs';
import { highHall, hallPanels } from '../buildings/high-hall.mjs';
import { inManhattan } from '../../src/generation/dressing/manhattan.ts';
import { isFlatiron, joinStoneCourses } from '../buildings/flatiron.mjs';
import { skySampling } from './day-sky.mjs';
import { SCAN, scanUniforms, sampleScan, scanNormal } from './scanned-materials.mjs';
import * as THREE from 'three';
import earcut from 'earcut';
import { BUILDING_LIMITS, BUILDING_USE_COLORS, buildingFoundationBottom, buildingSeed, isHighRise,
  neighborhoodBaySpacing } from '../../src/generation/buildings/model.ts';
import { pitchedRoofFrame, roofDownhill } from '../../src/generation/buildings/roof.ts';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
import { buildingRoofFaces, lowerStoreyRoof } from '../buildings/roof-planes.mjs';
import { dormerTrim, fittedRoofDetails, pitchedRoofDetails } from './roof-details.mjs';
import { semoyShopRoof } from '../regional/sites/semoy/shop-roof.mjs';
import { semoyShopFrame, semoyShopPart, semoyStorefrontCategory } from '../regional/sites/semoy/shop-survey.mjs';
import { roofInstallations } from './city-roofs.mjs';
import { doorKey, facadeDoorBand, facadeLevels, facadeWindowBand, insideBuilding, planInterior, portalDimensions, validDoorKey } from '../buildings/portal-plan.mjs';
import { shelterPlacement } from '../buildings/shelter-layout.mjs';
import { entranceGround, entryCharacter, planEntryApproach, planEntryCover } from '../buildings/entry-approach.mjs';
import { districtGarden } from './district-frontage.mjs';
import { districtApproach } from './district-paving.mjs';
import { facadeRelief, facadeWeathering, RUNOFF_DRAIN, RUNOFF_DROP_SCALE, RUNOFF_RANGE } from './facade-weathering.mjs';
import { circuitIndex } from '../game/power-grid.mjs';
import { apartmentRoomFunctions, HOUSE_GLASS, HOUSE_WINDOW_SLOT, houseWindowFunctions, houseWindowLight, houseWindowNight,
  houseWindowSurface, houseWindowShadow, paneReflectionFunctions } from './facade-glazing.mjs';
import { DAMAGE_GRID_FLAG, DAMAGE_SLOT_STRIDE, PLAIN_WINDOW_SLOT, windowCondition, windowConditionPhase, windowConditionFunctions } from './window-condition.mjs';
import { NOTICE_SLOT, STOREFRONT_ASPECT, STOREFRONT_SLOT, drawStorefrontMask, storefrontSignFunctions, storefrontSlot, storefrontTexture } from './storefront-signs.mjs';
import { shopArchitecture, shopRoomFunctions } from './shop-architecture.mjs';
import { limestoneOrder, limestoneBay, haussmannFacade, storefrontInsert, storefrontKit, streetFacadeKit, SURVEY_WINDOW_PROFILE } from './modular-facade-kit.mjs';
import { orleansTimberFront } from '../regional/orleans-timber-fronts.mjs';
import { orleansShopCorner } from '../regional/sites/orleans/shop-corner.mjs';
import { jeanneDArcFrontage } from '../regional/sites/orleans/jeanne-d-arc.mjs';
import { windowRevealFunctions } from './window-reveal.mjs';
import { planHouseFacades } from '../buildings/house-facades.mjs';
import { canPlanBalconies } from '../../src/generation/buildings/balcony-frontage.ts';
import { APARTMENT_FACADE, CONTEMPORARY_FACADE, WINDOW_RHYTHMS, apartmentComposition, balconyFrontages, balconyGeometry,
  balconyProfile, balconyRailSpacing, balconyRecessFits, balconyRows, balconySpan, balconyTerraceFits,
  balconyWindowSpan as windowSpan, terraceRow } from '../buildings/balcony-plan.mjs';
import { bounds, rayTriangle } from '../../src/physics/geometry.ts';

const MAX_DETAILED_BAYS = 120;
const MAX_ADDED_STREET_DISPLAY_BAYS = 48;
// Supplementary triangles per cell. Reserve an independent share for each
// trade so a long apartment frontage can't consume the shop or house budget.
const PROFILE_LIMITS = { masonry: 960, joinery: 720, shops: 480, rails: 1200 };
const MAX_RECESSED_BAYS = 240;
const RECESSED_FACADE_HEIGHT = 20;
const MAX_BALCONY_DETAIL_BUILDINGS = 12;
const MAX_SOFFIT_LEVEL_BAYS = 24;
const SOFFIT_DETAIL_HEIGHT = 12;
const MAX_BAYS_PER_EDGE = 10;
const MAX_TOWER_BAYS_PER_EDGE = 127;
const WINDOW_ROW_SCALE = 64;
const MIN_EDGE_METERS = 0.15;
const URBAN_WINDOW_GRID_OFFSET = 2;
const WINDOW_RHYTHM_GRID_STRIDE = 4;
const WINDOW_PARITY_GRID_STRIDE = 16;
const ATLAS_SLOT = { window: 1, door: 2, surround: 3, cornice: 4 };
const FINISH = { smooth: 0, plaster: 1, stone: 2, tile: 3, gravel: 4, glass: 5, brick: 6,
  wood: 7, metal: 8, slate: 9, concrete: 10, shutter: 11, curtainedGlass: 12, aluminium: 13, floorboards: 14,
  paintedBoards: 15, paintedRails: 16, cutStone: HOUSE_GLASS+1,
  shopTimber: 19, shopTimberGlass: 20, shopMetalGlass: 21, stoneTrim: 22, limeRender: 23, awning: 24 };
const REGIONAL_SHOP_ACCENTS={
  maghreb:[0x367675,0x426b94,0x805a39,0x994e39],
  japanese:[0x334862,0x594137,0x823e38,0x5e6552],
  loire:[0x435e4e,0x753e43,0x43556d,0x636354],
};
const SHOP_ACCENTS = [0x355754,0x783f3f,0x3d4d64,0x66634b,0x4f453d];

const ENTRANCE_DETAILS = {
  stoneFrame: { jamb: .16, head: .20, depth: .16, overhang: .18, finish: FINISH.stone },
  lintel: { jamb: 0, head: .14, depth: .13, overhang: .21, finish: FINISH.concrete },
};

const FACADE_STYLES = {
  house: { bay: 2.8, width: 0.47, sill: 0.29, lintel: 0.75 },
  apartments: APARTMENT_FACADE,
  office: { bay: 2.9, width: 0.74, sill: 0.21, lintel: 0.82 },
  industrial: { bay: 5.6, width: 0.62, sill: 0.47, lintel: 0.73 },
  service: { bay: 4.6, width: 0.35, sill: 0.53, lintel: 0.76 },
  civic: { bay: 3.25, width: 0.41, sill: 0.18, lintel: 0.86, entrance: ENTRANCE_DETAILS.stoneFrame },
  education: { bay: 3.55, width: 0.76, sill: 0.27, lintel: 0.82, entrance: ENTRANCE_DETAILS.lintel },
  healthcare: { bay: 2.8, width: 0.65, sill: 0.34, lintel: 0.75 },
  religious: { bay: 4.15, width: 0.29, sill: 0.26, lintel: 0.87, entrance: ENTRANCE_DETAILS.stoneFrame },
  cultural: { bay: 4.1, width: 0.47, sill: 0.21, lintel: 0.84, entrance: ENTRANCE_DETAILS.stoneFrame },
  transport: { bay: 4.5, width: 0.73, sill: 0.16, lintel: 0.82 },
  recreation: { bay: 4.8, width: 0.64, sill: 0.43, lintel: 0.76 },
};

const FACADE_COMPOSITIONS = {
  loireHouses: [
    { bay: 1.12, width: .91, sill: .26, lintel: .76, rhythm: 0, shutters: true },
    { bay: .96, width: .86, sill: .24, lintel: .79, rhythm: 1, shutters: true },
    { bay: 1.24, width: 1.15, sill: .31, lintel: .73, rhythm: 2, shutters: false },
  ],
};

function facadeStyle(building) {
  const { typology, use, kind } = building;
  if (building.venue==='town-hall') return FACADE_STYLES.civic;
  if (building.venue==='hospital') return FACADE_STYLES.healthcare;
  if (typology === 'garage' || typology === 'shed') return FACADE_STYLES.service;
  if (typology === 'office') return FACADE_STYLES.office;
  if (typology === 'place-of-worship') return FACADE_STYLES.religious;
  if (kind === 'civic' && use && Object.hasOwn(FACADE_STYLES,use)) return FACADE_STYLES[use];
  if (kind === 'industrial') return FACADE_STYLES.industrial;
  if (kind === 'civic' && use !== 'unknown') return FACADE_STYLES.civic;
  const apartment = typology === 'apartment' || typology === 'hotel' || (typology === 'unknown' && building.floors >= 3);
  return apartment ? FACADE_STYLES.apartments : FACADE_STYLES.house;
}

function facadeComposition(building, style, seed, showUses) {
  if (showUses) return null;
  let options;
  if (style === FACADE_STYLES.house && building.kind === 'residential' && building.profile === 'loire') {
    options = FACADE_COMPOSITIONS.loireHouses;
  } else if (style === FACADE_STYLES.apartments) {
    return apartmentComposition(building,seed);
  } else if (style === FACADE_STYLES.office) {
    options = CONTEMPORARY_FACADE;
  }
  return options ? options[(seed >>> 8) % options.length] : null;
}

function usesUrbanModules(building) {
  if (facadeStyle(building) !== FACADE_STYLES.apartments || building.kind !== 'residential' ||
    !['flat', 'terrace'].includes(building.roofStyle) || building.floors < 3) return false;
  if (!['modern', 'masonry', 'temperate', 'loire'].includes(building.profile)) return false;
  if (building.wallMaterialAuthority === 'tagged') return ['concrete', 'glass', 'metal'].includes(building.wallMaterial);
  return building.profile === 'modern' ||
    (building.typology === 'apartment' && building.roofAuthority === 'tagged' && building.floors >= 4);
}

function area(ring) {
  return ring.reduce((sum, p, i) => {
    const next = ring[(i + 1) % ring.length];
    return sum + p[0] * next[2] - next[0] * p[2];
  }, 0) / 2;
}

function perimeterEdges(ring, exterior, entryEdge, entryFraction, shopFrontEdges, ringIndex = 0) {
  const reverse = (area(ring) > 0) !== exterior;
  return ring.map((point, index) => {
    const next = ring[(index + 1) % ring.length];
    const [a, b] = reverse ? [next, point] : [point, next];
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const length = Math.hypot(dx, dz);
    return { a, b, index, ringIndex, reverse, length, dx: dx / length, dz: dz / length,
      entryFraction: entryFraction === undefined ? undefined : reverse ? 1-entryFraction : entryFraction,
      shopFront: exterior && !!shopFrontEdges?.includes(index), isEntrance: exterior && index === entryEdge, exterior };
  }).filter(edge => edge.length >= MIN_EDGE_METERS);
}

function fadedColor(hex, intensity = 1) {
  return new THREE.Color(hex).multiplyScalar(intensity);
}

// Give the dark end of the palette (slate, ironwork) more than a few
// quantisation steps. Decode to linear light before interpolation.
const packTint = channel => Math.round(255 * Math.sqrt(Math.min(1, Math.max(0, channel))));

function meshData() {
  const positions = [], normals = [], colors = [], indices = [], metricUvs = [], finishes = [], windowGrid = [];
  const windowBands = [];
  const groundHeights = [], approaches = [];
  let facadeEdge, facadeBase;
  let roofX = 1, roofZ = 0;
  // A facade panel shares a hard normal across its four vertices. Adjacent
  // panels can also change material tint independently within the same draw.
  function polygon(points, color, finish = FINISH.smooth, isRoof = false, grid, moduleUv, runoff) {
    const [a, b, c] = points;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-8) return;
    const offset = positions.length / 3;
    const horizontal = Math.hypot(nx, nz) || 1;
    const uX = isRoof ? roofX : -nz / horizontal;
    const uZ = isRoof ? roofZ : nx / horizontal;
    const normalX = Math.round(127 * nx / length), normalY = Math.round(127 * ny / length), normalZ = Math.round(127 * nz / length);
    const r = packTint(color.r), g = packTint(color.g), blue = packTint(color.b);
    for (const [i, point] of points.entries()) {
      const [x, y, z] = point;
      if (moduleUv) {
        // The negative slot uses the same attribute as distant procedural windows.
        const { edge, left, low, width, height, slot } = moduleUv;
        const along = (x - edge.a[0]) * edge.dx + (z - edge.a[2]) * edge.dz;
        windowGrid.push(Math.round(256 * (along - left) / width), Math.round(256 * (y - low) / height), -256 * slot);
      } else {
        windowGrid.push(grid ? (grid.first + (i >= 2 ? grid.columns : 0)) * 256 : 0,
          grid && (i === 1 || i === 2) ? grid.rows * WINDOW_ROW_SCALE : 0,
          grid ? Math.round((grid.width + WINDOW_RHYTHM_GRID_STRIDE * grid.rhythm + WINDOW_PARITY_GRID_STRIDE * grid.parity
            + (grid.urban ? URBAN_WINDOW_GRID_OFFSET : 0) + (grid.damage ? DAMAGE_GRID_FLAG : 0)) * 256) : 0);
      }
      if(grid)windowBands.push(grid.bottom,grid.top);
      else if(moduleUv?.light!==undefined)windowBands.push(Math.round(65535*moduleUv.light),moduleUv.aspect??0);
      else if(runoff){
        const {edge,station,sill,reach}=runoff;
        const distance=(x-edge.a[0])*edge.dx+(z-edge.a[2])*edge.dz-station;
        const position=Math.round(65535*(.5+.5*distance/RUNOFF_RANGE));
        const drop=sill===undefined ? RUNOFF_DRAIN :
          Math.max(1,Math.min(RUNOFF_DRAIN-1,1+Math.round(RUNOFF_DROP_SCALE*(sill-y)/reach)));
        windowBands.push(position,drop);
      }else windowBands.push(0,0);
      if(facadeEdge&&!isRoof&&Math.abs(ny)<.18*length){
        const {a,b,dx,dz,length}=facadeEdge;
        const t=Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[2])*dz)/length));
        groundHeights.push(y-a[1]-(b[1]-a[1])*t,y-facadeBase);
      }else groundHeights.push(100,100);
      positions.push(x, y, z);
      normals.push(normalX,normalY,normalZ);
      colors.push(r,g,blue);
      metricUvs.push(uX * x + uZ * z, isRoof ? roofX * z - roofZ * x : y);
      finishes.push(finish);
    }
    indices.push(offset, offset + 1, offset + 2);
    if (points.length === 4) indices.push(offset, offset + 2, offset + 3);
  }
  function top(a, b, c, color, finish) {
    const cross = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (cross < 0) polygon([a, c, b], color, finish, true);
    else polygon([a, b, c], color, finish, true);
  }
  function setRoofAxis(a, b) {
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const length = Math.hypot(dx, dz) || 1;
    roofX = dx / length;
    roofZ = dz / length;
  }
  function setFacade(edge,base){facadeEdge=edge;facadeBase=base;}
  return { positions, normals, colors, indices, metricUvs, finishes, windowGrid, windowBands, groundHeights, approaches,
    polygon, top, setRoofAxis, setFacade, facadeModules: 0, profiles:{...PROFILE_LIMITS} };
}

function wallPoint(edge, distance, height, offset = 0) {
  return [edge.a[0] + distance * edge.dx + offset * edge.dz,
    height, edge.a[2] + distance * edge.dz - offset * edge.dx];
}

// Extrude a convex section along an actual wall, including the two returns
// visible from the pavement. The last edge normally sits against the wall.
function moulding(data,edge,left,right,section,color,finish,closed=false){
  const end=x=>section.map(([y,z])=>wallPoint(edge,x,y,z));
  const a=end(left), b=end(right);
  for(let i=0;i<(closed?4:3);i++){
    const j=(i+1)%4;
    data.polygon([a[i],a[j],b[j],b[i]],color,finish);
  }
  data.polygon(a.slice().reverse(),color,finish);
  data.polygon(b,color,finish);
}

function cornice(data,edge,low,top,color,depth){
  if(!edge.profiled||data.profiles.masonry<18){
    wall(data,edge,0,edge.length,low,top,color,depth);
    return;
  }
  data.profiles.masonry-=18;
  const bead=top-(top-low)*.39;
  const foot=depth+.007, shoulder=Math.min(foot+.057,edge.trimLimit-.044);
  moulding(data,edge,0,edge.length,[[low,0],[low,foot],[bead,shoulder],[bead,0]],
    color.clone().multiplyScalar(.72),FINISH.stone);
  moulding(data,edge,0,edge.length,[[bead,0],[bead,shoulder+.044],[top-.009,shoulder+.044],[top,0]],
    color,FINISH.stone);
}

function wall(data, edge, start, end, low, high, color, offset = 0, finish = FINISH.smooth, moduleUv, runoff) {
  if (end - start < 0.001 || high - low < 0.001) return;
  // Reuse the lettering atlas. Only a complete, unbroken ground panel
  // can receive a notice, never a window, door, trim or a party wall.
  const note=edge.notice;
  if(note&&!moduleUv&&!runoff&&offset===0&&end-start>1.45&&low<=note.y&&high>note.y+.43&&
      [FINISH.brick,FINISH.stone,FINISH.plaster,FINISH.concrete,FINISH.cutStone,FINISH.limeRender].includes(finish)){
    data.storefrontSigns=(data.storefrontSigns??0)+1;
    moduleUv={edge,left:(start+end)*.5-.65,low:note.y,width:1.30,height:.36,slot:NOTICE_SLOT,light:note.index/8};
    delete edge.notice;
  }
  if(!runoff&&!moduleUv&&offset===0&&edge.drainage!==undefined&&end>edge.drainage-.32&&start<edge.drainage+.32)
    runoff={edge,station:edge.drainage};
  data.polygon([wallPoint(edge, start, low, offset), wallPoint(edge, start, high, offset),
    wallPoint(edge, end, high, offset), wallPoint(edge, end, low, offset)], color, finish, false, undefined, moduleUv,runoff);
}

function drainStation(edge,building) {
  if (!edge.isEntrance || edge.partyWall || edge.length<3 || building.height>13 ||
      !['gable','hip','mansard'].includes(building.roofStyle) || building.kind!=='residential') return;
  if (building.holes.length || building.roofHeight<.12) return;
  const roof=pitchedRoofFrame(building.outer,building.roofOrientation,building.roofDirectionDegrees);
  if (!roof) return;
  const [a,b]=roof.points;
  if (building.roofStyle==='gable' && Math.abs((b[0]-a[0])*edge.dx+(b[2]-a[2])*edge.dz)<roof.ridgeLength*.94) return;
  const preferRight=(edge.entryFraction??.5)<.51;
  const edgeGap=.37;
  let along=preferRight ? edge.length-edgeGap : edgeGap;
  if (edge.garageFraction!==undefined && Math.abs(along-edge.garageFraction*edge.length)<1.7) {
    along=edge.length-along;
    if (Math.abs(along-(edge.entryFraction??.5)*edge.length)<.95) return;
  }
  return along;
}

function zincDrainage(data,edge,building,top) {
  const along=edge.drainage;
  if(along===undefined)return;
  const ground=edge.a[1]+(edge.b[1]-edge.a[1])*along/edge.length;
  const zinc=fadedColor(0x7d8582), shadow=fadedColor(0x616969);
  const corners=[
    [top-.092,.221], [top-.185,.180], [top-.337,.084],
    [Math.max(building.baseY+.28,ground+.23),.084], [Math.max(building.baseY+.16,ground+.12),.154],
  ];
  const pipe=corners.map(([y,offset],i)=>{
    const [beforeY,beforeOffset]=corners[Math.max(0,i-1)], [afterY,afterOffset]=corners[Math.min(corners.length-1,i+1)];
    const dy=afterY-beforeY, dz=afterOffset-beforeOffset, len=Math.hypot(dy,dz);
    return Array.from({length:6},(_,side)=>{
      const angle=side*Math.PI/3, r=Math.sin(angle)*.041/len;
      return wallPoint(edge,along+Math.cos(angle)*.041,y-dz*r,offset+dy*r);
    });
  });
  for (let i=0;i<pipe.length-1;i++) for (let side=0;side<6;side++) {
    const next=(side+1)%6;
    data.polygon([pipe[i][side],pipe[i+1][side],pipe[i+1][next],pipe[i][next]],i===pipe.length-2?shadow:zinc,FINISH.metal);
  }
  const gutter=(s,y,offset)=>wallPoint(edge,s,y,offset);
  const left=.07,right=edge.length-.07;
  data.polygon([gutter(left,top-.036,.22),gutter(left,top-.136,.165),gutter(right,top-.136,.165),gutter(right,top-.036,.22)],zinc,FINISH.metal);
  data.polygon([gutter(left,top-.136,.165),gutter(left,top-.122,.052),gutter(right,top-.122,.052),gutter(right,top-.136,.165)],shadow,FINISH.metal);
}

function buildFoundation(data, edge, building, color, openings = []) {
  const {baseY} = building;
  const bottomA = buildingFoundationBottom(building, edge.ringIndex, edge.index, edge.a[1], .12);
  const bottomB = buildingFoundationBottom(building, edge.ringIndex, edge.index, edge.b[1], .12);
  const a = wallPoint(edge, 0, bottomA), b = wallPoint(edge, edge.length, bottomB);
  const topA = wallPoint(edge, 0, baseY), topB = wallPoint(edge, edge.length, baseY);
  const runoff=edge.drainage===undefined ? undefined : {edge,station:edge.drainage};
  if(openings.some(opening=>opening.floor<baseY)){
    const strip=(left,right,top,minimum=-Infinity)=>{
      if(right-left<.001)return;
      const bottom=station=>Math.min(top,Math.max(minimum,bottomA+(bottomB-bottomA)*station/edge.length));
      data.polygon([wallPoint(edge,left,bottom(left)),wallPoint(edge,left,top),wallPoint(edge,right,top),
        wallPoint(edge,right,bottom(right))],color,FINISH.stone);
    };
    let start=0;
    for(const {left,right,floor,lintel} of openings){
      if(floor>=baseY)continue;
      strip(start,left,baseY);
      strip(left,right,floor);
      if(lintel<baseY)strip(left,right,baseY,lintel);
      start=right;
    }
    strip(start,edge.length,baseY);
    return;
  }
  // Triangles keep the foundation attached when only one end of this edge is downhill.
  data.polygon([a, topA, topB], color, FINISH.stone,false,undefined,undefined,runoff);
  data.polygon([a, topB, b], color, FINISH.stone,false,undefined,undefined,runoff);
}

function openingReveal(data, edge, left, right, low, high, palette, depth) {
  const point = (s, y, offset = 0) => wallPoint(edge, s, y, offset);
  const a = point(left, low), b = point(left, high), c = point(right, high), d = point(right, low);
  const e = point(left, low, -depth), f = point(left, high, -depth);
  const g = point(right, high, -depth), h = point(right, low, -depth);
  data.polygon([a, b, f, e], palette.reveal);
  data.polygon([d, h, g, c], palette.reveal);
  data.polygon([a, e, h, d], palette.trim);
  data.polygon([b, c, g, f], palette.reveal);
}

function windowSill(data,edge,left,right,low,high,palette){
  const ledgeStart=Math.max(0,left-.05), ledgeEnd=Math.min(edge.length,right+.05);
  const stone=edge.streetModules?.stone??palette.streetStone;
  if(stone&&edge.streetRelief&&left>.14&&right<edge.length-.14){
    const block=(a,b,y,top,depth)=>facadeBlock(data,edge,a,b,y,top,depth,stone,FINISH.stoneTrim);
    block(left-.095,right+.095,low-.108,low-.047,.115);
    block(left-.135,right+.135,low-.047,low-.012,.193);
    const point=(s,y,offset)=>wallPoint(edge,s,y,offset);
    data.polygon([point(left-.135,low-.012,.193),point(left-.135,low,.011),
      point(right+.135,low,.011),point(right+.135,low-.012,.193)],stone,FINISH.stoneTrim);
    block(left-.092,left,low,high,.054);
    block(right,right+.092,low,high,.054);
    block(left-.107,right+.107,high,high+.113,.092);
    block(left-.129,right+.129,high+.113,high+.148,.133);
  }else if(palette.masonryTrim&&edge.isEntrance&&left>.12&&right<edge.length-.12){
    facadeBlock(data,edge,left-.085,right+.085,low-.090,low-.016,.137,palette.masonryTrim,FINISH.stone);
    for(const [a,b] of [[left-.062,left],[right,right+.062]])
      facadeBlock(data,edge,a,b,low,high,.038,palette.masonryTrim,FINISH.stone);
    facadeBlock(data,edge,left-.092,right+.092,high,high+.124,.078,palette.masonryTrim,FINISH.stone);
  }else if(edge.profiled&&data.profiles.masonry>=6){
    data.profiles.masonry-=6;
    const depth=Math.min(.153,edge.trimLimit);
    moulding(data,edge,ledgeStart,ledgeEnd,[[low-.095,0],[low-.095,depth-.016],[low-.021,depth],[low,0]],
      palette.trim,FINISH.stone);
  }else{
    wall(data,edge,ledgeStart,ledgeEnd,low-.065,low-.018,palette.trim,.095,FINISH.stone);
    const point=(s,y,offset)=>wallPoint(edge,s,y,offset);
    data.polygon([point(ledgeStart,low-.018,.095),point(ledgeStart,low),
      point(ledgeEnd,low),point(ledgeEnd,low-.018,.095)],palette.trim,FINISH.stone);
  }
  if(!edge.streetRelief&&!palette.masonryTrim&&palette.domestic&&edge.isEntrance){
    for(const [a,b] of [[left-.041,left],[right,right+.041]])
      wall(data,edge,a,b,low,high,palette.trim,.019,FINISH.stone);
    if(edge.profiled&&data.profiles.masonry>=8){
      data.profiles.masonry-=8;
      moulding(data,edge,Math.max(0,left-.064),Math.min(edge.length,right+.064),
        [[high,0],[high,.045],[high+.075,.087],[high+.085,0]],palette.trim,FINISH.stone);
    }else wall(data,edge,left-.041,right+.041,high,high+.075,palette.trim,.026,FINISH.stone);
  }
}

// The stone lip projects 193 mm. Rest the bottom bar on it and bury the
// returns in the two stone jambs. No platform, trigger or new floor.
function dressBay(data,edge,left,right,low,high,bottom,ceiling,row,palette){
  if(left<=.14||right>=edge.length-.14)return;
  const kit=limestoneBay(edge.order,left,right,low,high,bottom,ceiling,row);
  if(!kit)return;
  const stone=edge.streetModules?.stone??palette.streetStone;
  if(!stone)return;
  const middle=(left+right)*.5;
  if(kit.key&&data.profiles.masonry>=10){
    // A tapered key, sitting across both lintel courses.
    const point=(x,y,d)=>wallPoint(edge,middle+x,high+y,d);
    const contour=d=>[point(-.083,.004,d),point(-.144,.224,d),point(.144,.224,d),point(.083,.004,d)];
    const front=contour(.16),back=contour(.002);
    data.polygon(front,stone,FINISH.stoneTrim);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      data.polygon([back[i],back[j],front[j],front[i]],stone,FINISH.stoneTrim);
    }
    data.profiles.masonry-=10;
  }
  if(kit.brackets&&data.profiles.masonry>=20){
    for(const x of [left+.065,right-.065]){
      moulding(data,edge,x-.079,x+.079,[[low-.31,0],[low-.31,.062],[low-.052,.17],[low-.052,0]],
        stone,FINISH.stoneTrim);
    }
    data.profiles.masonry-=20;
  }
  if(!kit.guard)return;
  const count=Math.ceil((right-left)/.143),cost=12+6*(count+1)+12;
  if(data.profiles.rails<cost)return;
  const iron=fadedColor(0x303738), cap=fadedColor(0x534734);
  const a=left-.035,b=right+.035;
  glazingBar(data,edge,a,b,low+.306,low+.342,.142,.094,cap,FINISH.metal,true);
  // Thin bars terminate in the jambs. The back is open to the window.
  glazingBar(data,edge,a,b,low+.042,low+.069,.136,.107,iron,FINISH.metal,true);
  for(let i=0;i<=count;i++){
    const x=left+(right-left)*i/count;
    glazingBar(data,edge,x-.012,x+.012,low+.064,low+.308,.131,.111,iron,FINISH.metal,false);
  }
  for(const x of [a+.011,b-.011]){
    glazingBar(data,edge,x-.012,x+.012,low-.006,low+.31,.135,.04,iron,FINISH.metal,false);
  }
  data.profiles.rails-=cost;
  data.sillGuards++;
}

function fittedWindowTrim(data,edge,left,right,low,high,ceiling,color,fullHeight){
  const {jamb,head,sill,sillDepth}=SURVEY_WINDOW_PROFILE;
  if(left<jamb||edge.length-right<jamb)return;
  const block=(a,b,y,top,depth)=>facadeBlock(data,edge,a,b,y,top,depth,color,FINISH.stoneTrim);
  block(left-jamb,left,low,high,.055);
  block(right,right+jamb,low,high,.055);
  const cap=Math.min(ceiling,high+head);
  if(cap>high+.018)block(left-jamb,right+jamb,high,cap,.10);
  if(!fullHeight)block(left-jamb,right+jamb,low-sill,low-.012,sillDepth);
}

function glazingBar(data,edge,left,right,low,high,face,back,color,finish,horizontal){
  const contour=offset=>[[left,low],[left,high],[right,high],[right,low]]
    .map(([x,y])=>wallPoint(edge,x,y,offset));
  const front=contour(face), inside=contour(back);
  data.polygon(front,color,finish);
  // Ends meet another rail or the sash. Only the two exposed bevels are needed.
  for(const i of horizontal ? [1,3] : [0,2]){
    const next=(i+1)%4;
    data.polygon([inside[i],inside[next],front[next],front[i]],color,finish);
  }
}

// Only track panes with a real void behind them. The original quad uses
// the same six indices in worker output and in the main-thread builder.
function trackPane(data,edge,left,right,bottom,top,damage,clearSpan=false){
  if(!data.panes||data.panes.length>=16||edge.partyWall||damage>=DAMAGE_SLOT_STRIDE*3||
     bottom>data.paneBase+1.43||top<data.paneBase+1.12||top>data.paneBase+3.45)return;
  const along=(left+right)*.5;
  // The pane is breakable as a whole. A crossing must fit on one
  // side of any vertical mullion, which always remains solid.
  const divider=typeof clearSpan==='number'?clearSpan:undefined;
  const span=divider===undefined?right-left:Math.max(right-divider,divider-left)-.03;
  const offset=divider===undefined?0:(divider>along?-1:1)*((right-left-span)*.5);
  data.panes.push({clearSpan:!!clearSpan,span,offset,suffix:'/pane/'+edge.index+'/'+Math.round(along*100),
    width:right-left,height:top-bottom,yaw:Math.atan2(-edge.dz,edge.dx),
    point:wallPoint(edge,along,(bottom+top)*.5),index:data.indices.length,vertex:data.positions.length/3});
}

function houseWindow(data,edge,left,right,low,high,palette,variant,damage){
  const {color,traditional}=palette.windowJoinery;
  const depth=traditional ? .19 : .146;
  const finish=traditional ? FINISH.paintedBoards : FINISH.aluminium;
  openingReveal(data,edge,left,right,low,high,palette,depth-.055);
  const frameWidth=Math.min(.076,(right-left)*.13,(high-low)*.13);
  const sashWidth=frameWidth*.61;
  const ring=(inset,face)=>[
    [left+inset,low+inset],[left+inset,high-inset],[right-inset,high-inset],[right-inset,low+inset],
  ].map(([x,y])=>wallPoint(edge,x,y,face));
  // Both profiles share the rebate edge, so the join is closed from either side.
  const frame=ring(0,-depth+.055), rebate=ring(frameWidth,-depth+.035);
  const seal=ring(frameWidth+sashWidth,-depth+.006);
  const outerTint=color.clone().multiplyScalar(.79);
  for(let i=0;i<4;i++){
    const next=(i+1)%4;
    data.polygon([frame[i],frame[next],rebate[next],rebate[i]],outerTint,finish);
    data.polygon([rebate[i],rebate[next],seal[next],seal[i]],color,finish);
  }
  const clear=frameWidth+sashWidth;
  const x0=left+clear,x1=right-clear,y0=low+clear,y1=high-clear;
  const glassTint=palette.glass.clone().multiplyScalar(.89+.22*variant);
  const slot=HOUSE_WINDOW_SLOT+(variant<.26 ? 0 : variant<.54 ? 1 : variant<.86 ? 2 : 3);
  const light=houseWindowLight(edge.lightSeed??0,edge.index,(left+right)*.5,low-(edge.lightBase??low));
  trackPane(data,edge,x0,x1,y0,y1,damage);
  wall(data,edge,x0-.012,x1+.012,y0-.012,y1+.012,glassTint,-depth,HOUSE_GLASS,
    {edge,left:x0,low:y0,width:x1-x0,height:y1-y0,slot:slot+damage,light});
  if(x1-x0>.47){
    const centre=x0+(x1-x0)*(traditional || variant<.64 ? .5 : .64);
    const half=traditional ? .023 : .025;
    const barDepth=-depth+.024;
    glazingBar(data,edge,centre-half,centre+half,y0-.012,y1+.012,barDepth,-depth+.003,color,finish,false);
    if(traditional&&y1-y0>.74){
      for(const ratio of [.34,.68]){
        const y=y0+(y1-y0)*ratio;
        for(const [a,b] of [[x0-.012,centre-half],[centre+half,x1+.012]])
          glazingBar(data,edge,a,b,y-.013,y+.013,barDepth,-depth+.004,color,FINISH.paintedRails,true);
      }
    }
  }
  windowSill(data,edge,left,right,low,high,palette);
  data.houseWindows=(data.houseWindows??0)+1;
}

// Spare component in the glazing band. Keep zero on signs, shop displays,
// doors and interactive glass whose opening is managed by the door layer.
function roomBand(edge,left,right,low,high){
  const light=houseWindowLight(edge.lightSeed??0,edge.index,(left+right)*.5,low-(edge.lightBase??low));
  const aspect=Math.round(16384*Math.min(3.9,(high-low)/Math.max(.15,right-left)));
  return {light,aspect};
}

function opening(data, edge, left, right, low, high, palette, type, variant, damage) {
  const glazedEntry = type === 'shop' || type === 'public';
  const depth = glazedEntry ? 0.075 : 0.13;
  openingReveal(data, edge, left, right, low, high, palette, depth);

  if (type === 'loading') {
    wall(data, edge, left, right, low, high, palette.frame, -depth);
    wall(data, edge, left + .075, right - .075, low, high - .085, palette.shutter, -depth + .008, FINISH.shutter);
    return;
  }
  const frame = glazedEntry ? 0.045 : 0.065;
  const glazing = high - low;
  const tint = palette.glass.clone().multiplyScalar(0.78 + 0.28 * variant);
  const topTint = tint.clone().multiplyScalar(1.35);
  const divider = low + glazing * (type === 'door' ? 0.50 : 0.62);
  const frameColor = type === 'door' ? palette.door : palette.frame;
  wall(data, edge, left, right, low, high, frameColor, -depth);
  const room=type==='window'&&edge.exterior&&!edge.partyWall?roomBand(edge,left,right,low,high):undefined;
  const wearUv=damage||room ? {edge,left:left+frame,low:low+frame,width:right-left-2*frame,
    height:high-low-2*frame,slot:PLAIN_WINDOW_SLOT+(damage??0),...room} : undefined;
  const pane=(bottom,top,color)=>{
    const x0=left+frame,x1=right-frame, inset=-depth+.008;
    wall(data,edge,x0,x1,bottom,top,color,inset,FINISH.glass,wearUv);
  };
  if (type === 'door') {
    wall(data,edge,left+frame,right-frame,low+frame,divider,palette.door,-depth+.008,FINISH.wood);
    const handle = right - frame - .12;
    wall(data,edge,handle-.012,handle+.09,low+.95,low+.976,palette.trim,-depth+.04,FINISH.metal);
  } else pane(low+frame,divider,tint);
  pane(divider+frame*.72,high-frame,topTint);
  if (type !== 'door' && right - left >= 0.9) {
    const mid = (left + right) / 2;
    if(edge.profiled&&data.profiles.joinery>=10){
      data.profiles.joinery-=10;
      glazingBar(data,edge,mid-frame*.40,mid+frame*.40,low+frame,high-frame,
        -depth+.045,-depth+.006,frameColor,FINISH.aluminium,false);
      glazingBar(data,edge,left+frame,right-frame,divider,divider+frame*.72,
        -depth+.035,-depth,frameColor,FINISH.aluminium,true);
    }else wall(data, edge, mid - frame * 0.33, mid + frame * 0.33, low + frame, high - frame, frameColor, -depth + 0.013);
    if (type==='public') {
      for (const offset of [-.095,.095])
        wall(data,edge,mid+offset-.015,mid+offset+.015,low+.82,Math.min(high-frame,low+1.22),palette.trim,-depth+.036,FINISH.metal);
      wall(data,edge,left+frame,right-frame,low+1.32,Math.min(high-frame,low+1.365),palette.trim,-depth+.02);
    }
  }
  if (type === 'window'&&!edge.fittedTrim) windowSill(data,edge,left,right,low,high,palette);
}

function shopDisplay(data, edge, left, right, low, high, palette, variant, damage) {
  const depth=.151, width=right-left, height=high-low;
  const frame=Math.min(.076,width*.12,height*.11), transom=high-Math.min(.46,height*.23);
  const glassLeft=left+frame,glassRight=right-frame,glassLow=low+frame,glassHigh=high-frame;
  const joinery=palette.shopJoinery,glass=palette.glass.clone().multiplyScalar(.69+variant*.23);
  const detail=damage?{edge,left:glassLeft,low:glassLow,width:glassRight-glassLeft,
    height:glassHigh-glassLow,slot:PLAIN_WINDOW_SLOT+damage}:undefined;
  openingReveal(data,edge,left,right,low,high,palette,depth);
  wall(data,edge,left,right,low,high,joinery,-depth,FINISH.aluminium);
  wall(data,edge,glassLeft,glassRight,glassLow,transom,glass,-depth+.009,FINISH.glass,detail);
  wall(data,edge,glassLeft,glassRight,transom,glassHigh,palette.glass,-depth+.009,FINISH.glass,detail);
  glazingBar(data,edge,glassLeft,glassRight,transom-.023,transom+.023,-depth+.053,-depth+.009,joinery,FINISH.aluminium,true);
  if(width>1.15){
    const mid=(left+right)*.5;
    glazingBar(data,edge,mid-.023,mid+.023,glassLow,transom-.023,-depth+.053,-depth+.009,joinery,FINISH.aluminium,false);
  }
  const overhang=Math.min(.07,left,edge.length-right);
  if(overhang>.014)facadeBlock(data,edge,left-overhang,right+overhang,low-.067,low+.014,.059,palette.trim,palette.groundFinish);
  data.shopDisplays=(data.shopDisplays??0)+1;
}

function modularShopDisplay(data,edge,left,right,low,high,palette,variant,damage,bay) {
  const {detail,family,frame,stone,shutter}=palette.shop;
  const {depth,panel,fillet}=detail;
  const {stile,kick,transom,mullion}=storefrontInsert(left,right,low,high,detail,bay);
  const timber=family==='timber', finish=timber?FINISH.shopTimber:FINISH.aluminium;
  const x0=left+stile,x1=right-stile,y0=low+kick,y1=high-stile,back=-depth;
  const bar=(a,b,c,d,horizontal)=>glazingBar(data,edge,a,b,c,d,back+.076,back+.008,frame,finish,horizontal);
  openingReveal(data,edge,left,right,low,high,palette,depth);
  bar(left,x0,low,high,false);
  bar(x1,right,low,high,false);
  bar(x0,x1,y1,high,true);
  wall(data,edge,x0,x1,low,y0,panel,back+.031,finish);
  if(family==='shutter'){
    wall(data,edge,x0,x1,y0,y1,shutter,back+.012,FINISH.shutter);
    bar(x0,x1,high-.146,high-.038,true);
    wall(data,edge,x0,x1,y0+.007,y0+.043,fillet,back+.048,FINISH.metal);
  }else{
    const pane=palette.glass.clone().multiplyScalar(.92+.20*variant);
    const glass=(a,b,c,d,color,surface)=>wall(data,edge,a,b,c,d,color,back+.012,surface,
      {edge,left:x0,low:c,width:x1-x0,height:d-c,slot:PLAIN_WINDOW_SLOT+damage});
    if(edge.shopCorner||edge.streetModules){
      const lowerRail=y0+(transom-y0)*(timber?.36:.28+.12*(bay%2));
      const veil=!timber&&bay%3!==1;
      glass(x0,x1,y0,lowerRail,pane.clone().lerp(panel,veil?.46:.26),veil?FINISH.curtainedGlass:FINISH.glass);
      trackPane(data,edge,x0,x1,lowerRail,transom,damage,mullion??true);
      glass(x0,x1,lowerRail,transom,pane,FINISH.glass);
      if(timber)bar(x0,x1,lowerRail-.016,lowerRail+.016,true);
    }else{
      trackPane(data,edge,x0,x1,y0,transom,damage,mullion??true);
      glass(x0,x1,y0,transom,pane,timber?FINISH.shopTimberGlass:FINISH.shopMetalGlass);
      data.shopWindows=(data.shopWindows??0)+1;
    }
    glass(x0,x1,transom,y1,pane.clone().multiplyScalar(1.40),FINISH.glass);
    bar(x0,x1,transom-.023,transom+.023,true);
    if(mullion!==undefined)bar(mullion-.027,mullion+.027,y0,transom,false);
    wall(data,edge,x0,x1,y0-.026,y0+.004,fillet,back+.081,finish);
    if(timber&&x1-x0>.58){
      wall(data,edge,x0+.068,x1-.068,low+.071,y0-.052,frame,back+.048,finish);
      wall(data,edge,x0+.068,x1-.068,low+.071,low+.091,fillet,back+.050,finish);
    }
  }
  const lip=Math.min(.09,left,edge.length-right);
  if(lip>.014)facadeBlock(data,edge,left-lip,right+lip,low-.072,low+.011,.095,stone,FINISH.stoneTrim);
  data.shopDisplays=(data.shopDisplays??0)+1;
}

function detailedShopDisplay(data,edge,left,right,low,high,palette,variant,damage,bay) {
  if(palette.shop.detail&&high-low>1.10){
    modularShopDisplay(data,edge,left,right,low,high,palette,variant,damage,bay);
    return;
  }
  const { family, frame }=palette.shop;
  const timber=family==='timber', width=right-left, height=high-low;
  const depth=timber?.207:.174;
  const rail=Math.min(timber?.087:.047,width*.09);
  const finish=timber?FINISH.shopTimber:FINISH.aluminium;
  const shade=frame.clone().multiplyScalar(.69);
  openingReveal(data,edge,left,right,low,high,palette,depth);
  wall(data,edge,left,right,low,high,shade,-depth,finish);
  if(family==='shutter'){
    const side=Math.min(.058,width*.10);
    wall(data,edge,left+side,right-side,low+.025,high-.09,palette.shop.shutter??palette.shutter,-depth+.014,FINISH.shutter);
    wall(data,edge,left,right,high-.124,high,frame,-depth+.052,FINISH.metal);
    wall(data,edge,left+side,right-side,low+.032,low+.078,frame,-depth+.036,FINISH.metal);
  }else{
    const x0=left+rail,x1=right-rail,y0=low+Math.min(timber?.235:.068,height*.22),y1=high-rail;
    const transom=y1-Math.min(timber?.31:.43,height*.24), paneDepth=-depth+.009;
    const pane=palette.glass.clone().multiplyScalar(.81+.24*variant);
    const uv={edge,left:x0,low:y0,width:x1-x0,height:y1-y0,slot:PLAIN_WINDOW_SLOT+damage};
    if(edge.shopCorner){
      // These large panes use the standard glass pass. The recessed frames
      // and the upper transom give them depth without shading a room per pixel.
      wall(data,edge,x0,x1,y0,transom,pane,paneDepth,FINISH.glass,uv);
      const upperUv={...uv,low:transom,height:y1-transom};
      wall(data,edge,x0,x1,transom,y1,pane.clone().multiplyScalar(1.34),paneDepth,FINISH.glass,upperUv);
    }else{
      wall(data,edge,x0,x1,y0,y1,pane,paneDepth,timber?FINISH.shopTimberGlass:FINISH.shopMetalGlass,uv);
      data.shopWindows=(data.shopWindows??0)+1;
    }
    const bar=(a,b,c,d,horizontal)=>glazingBar(data,edge,a,b,c,d,-depth+.069,paneDepth,frame,finish,horizontal);
    bar(left,x0,low,high,false);
    bar(x1,right,low,high,false);
    bar(x0,x1,y1,high,true);
    bar(x0,x1,transom-rail*.37,transom+rail*.37,true);
    if(width>1.17){
      const centre=(x0+x1)*.5;
      bar(centre-rail*.42,centre+rail*.42,y0,transom+rail*.37,false);
    }
    if(timber){
      bar(x0,x1,low,low+.049,true);
      bar(x0,x1,y0-.044,y0,true);
      const centre=(x0+x1)*.5;
      bar(centre-.027,centre+.027,low+.045,y0-.04,false);
      wall(data,edge,x0+.044,x1-.044,low+.061,y0-.053,frame,-depth+.040,finish);
    }
  }
  const overhang=Math.min(.075,left,edge.length-right);
  if(overhang>.014)facadeBlock(data,edge,left-overhang,right+overhang,low-.072,low+.012,.071,palette.shop.stone,FINISH.stoneTrim);
  data.shopDisplays=(data.shopDisplays??0)+1;
}

function shopSurround(data,edge,start,end,left,right,bottom,top,signTop,palette,lettering,portal,awning) {
  const {family,frame,fascia,stone,cloth}=palette.shop;
  const timber=family==='timber', rail=timber?FINISH.shopTimber:FINISH.aluminium;
  const pilaster=Math.min(timber?.175:.073,left-start-.021,end-right-.021);
  const y=top+.021, outset=timber?.115:.076;
  if(pilaster>.035){
    for(const [a,b] of [[left-pilaster,left],[right,right+pilaster]]){
      facadeBlock(data,edge,a,b,bottom,top,outset,frame,rail);
      if(timber)facadeBlock(data,edge,a-.008,b+.008,top-.119,top,outset+.023,fascia,rail);
      if(palette.shop.detail&&b-a>.052){
        const margin=(b-a)*.22;
        if(edge.profiled&&data.profiles.shops>=10&&top-bottom>.6){
          data.profiles.shops-=10;
          glazingBar(data,edge,a+margin,b-margin,bottom+.135,top-.119,outset+.024,outset,
            palette.shop.detail.panel,rail,false);
          glazingBar(data,edge,a,b,top-.119,top-.088,outset+.035,outset,palette.shop.detail.fillet,rail,true);
        }else wall(data,edge,a+margin,b-margin,bottom+.17,top-.15,palette.shop.detail.panel,outset+.002,rail);
        facadeBlock(data,edge,a,b,bottom,bottom+.135,outset+.022,stone,FINISH.stoneTrim);
      }
    }
  }
  const x0=Math.max(start+.014,left-Math.max(.045,pilaster)),x1=Math.min(end-.014,right+Math.max(.045,pilaster));
  if(!edge.shopCorner&&signTop-y>=.18){
    const cap=timber?.046:.029;
    facadeBlock(data,edge,x0,x1,y,signTop,outset,fascia,rail);
    facadeBlock(data,edge,x0-.009,x1+.009,signTop-cap,signTop,outset+.037,frame,rail);
    wall(data,edge,x0+.025,x1-.025,y+.016,signTop-cap-.007,fascia,outset+.002,rail,
      storefrontUv(data,edge,x0+.045,x1-.045,y+.021,signTop-cap-.013,lettering));
  }
  // The door's support and step heights come from its playable approach.
  if(!portal&&bottom-palette.baseY>.10&&timber){
    const supported=Math.min(.28,bottom-palette.baseY);
    facadeBlock(data,edge,x0,x1,bottom-supported,bottom-.077,.049,stone,FINISH.stoneTrim);
  }
  if(awning){
    const back=top+.010, front=top-.132, projection=.72;
    const sheet=[wallPoint(edge,x0,front,projection),wallPoint(edge,x0,back,.082),
      wallPoint(edge,x1,back,.082),wallPoint(edge,x1,front,projection)];
    data.polygon(sheet,cloth,FINISH.awning);
    data.polygon([...sheet].reverse(),cloth,FINISH.awning);
    wall(data,edge,x0,x1,front-.082,front,cloth,projection,FINISH.awning);
    const brackets=frame.clone().multiplyScalar(.69);
    for(const x of [x0+.055,x1-.055]){
      const brace=[wallPoint(edge,x,front-.096,.106),wallPoint(edge,x,front-.023,projection-.065),
        wallPoint(edge,x,front+.009,projection-.065),wallPoint(edge,x,front-.073,.106)];
      data.polygon(brace,brackets,FINISH.metal);
      data.polygon([...brace].reverse(),brackets,FINISH.metal);
    }
  }
}

// One folded metal canopy for the whole row. It needs a complete, level
// fascia and free space up to the next slab, even at the uphill corner.
function shopCanopy(data,edge,building,shop,bays,head,ceiling,entry,lettering){
  if(!edge.profiled||!shop||shop.family!=='aluminium'||shop.cloth||edge.secondaryAccess||
      edge.garageFraction!==undefined||edge.publicEntrances||edge.shopCorner||edge.length<2.6||
      bays<2||edge.length/bays>4.5||head+.55>ceiling-.19)return;
  const projection=Math.min(.91,(building.entrySetback??2)-.18);
  if(projection<.52||head+.08<Math.max(edge.a[1],edge.b[1],building.baseY)+2.4)return;
  const sign=edge.isEntrance&&lettering!==undefined;
  const cost=24+(bays+1)*10+(sign?26:0);
  if(data.profiles.shops<cost)return;
  data.profiles.shops-=cost;
  const h=head+.54, z=projection;
  const frame=shop.frame, panel=shop.detail?.panel??frame, lip=shop.detail?.fillet??shop.stone;
  moulding(data,edge,.035,edge.length-.035,[[h-.062,0],[h-.165,z],[h-.095,z],[h,0]],
    panel,FINISH.aluminium);
  moulding(data,edge,.022,edge.length-.022,[[h-.206,z-.041],[h-.206,z+.026],[h-.089,z+.026],[h-.089,z-.041]],
    frame,FINISH.aluminium,true);
  wall(data,edge,.022,edge.length-.022,h-.191,h-.164,lip,z+.028,FINISH.metal);
  for(let i=0;i<=bays;i++){
    const x=Math.max(.083,Math.min(edge.length-.083,i*edge.length/bays));
    moulding(data,edge,x-.032,x+.032,[[h-.31,0],[h-.208,z-.032],[h-.161,z-.032],[h-.064,0]],
      frame,FINISH.aluminium);
  }
  if(!sign)return;
  const x=edge.length*(entry+.5)/bays, half=Math.min(1.46,edge.length/bays*.49);
  const left=x-half,right=x+half, low=h-.39, high=h+.035;
  moulding(data,edge,left,right,[[low,z-.024],[low,z+.064],[high,z+.064],[high,z-.024]],
    shop.fascia,FINISH.aluminium,true);
  wall(data,edge,left+.021,right-.021,low+.014,high-.014,shop.fascia,z+.067,FINISH.smooth,
    storefrontUv(data,edge,left+.055,right-.055,low+.016,high-.016,lettering));
  for(const y of [low,high-.021])
    glazingBar(data,edge,left,right,y,y+.021,z+.078,z+.064,lip,FINISH.metal,true);
  return true;
}

function shopCornerCornice(data,edge,left,right,bottom,top,depth,color,finish) {
  const {startMiter,endMiter}=edge.shopCorner;
  const a=wallPoint(edge,left,bottom), b=wallPoint(edge,left,top);
  const c=wallPoint(edge,right,top), d=wallPoint(edge,right,bottom);
  const outerLeft=left+depth*(startMiter??0), outerRight=right+depth*(endMiter??0);
  const e=wallPoint(edge,outerLeft,bottom,depth), f=wallPoint(edge,outerLeft,top,depth);
  const g=wallPoint(edge,outerRight,top,depth), h=wallPoint(edge,outerRight,bottom,depth);
  for(const face of [[e,f,g,h],[b,c,g,f],[a,e,h,d]])data.polygon(face,color,finish);
  if(startMiter===undefined)data.polygon([a,b,f,e],color,finish);
  if(endMiter===undefined)data.polygon([d,h,g,c],color,finish);
}

function stripedShopAwning(data,edge,left,right,head,cloth,stripe) {
  const projection=.91, lip=head-.18;
  const stripes=Math.max(2,Math.round((right-left)/.29));
  for(let i=0;i<stripes;i++){
    const x0=left+(right-left)*i/stripes, x1=left+(right-left)*(i+1)/stripes;
    const face=[wallPoint(edge,x0,lip,projection),wallPoint(edge,x0,head,.105),
      wallPoint(edge,x1,head,.105),wallPoint(edge,x1,lip,projection)];
    const color=i%2 ? stripe : cloth;
    data.polygon(face,color,FINISH.awning);
    data.polygon(face.reverse(),color,FINISH.awning);
    wall(data,edge,x0,x1,lip-.085,lip,color,projection,FINISH.awning);
  }
}

function shopCornerBands(data,building,edge,layout,palette,groundTop,head) {
  const {startMiter,endMiter,category,trimOnly}=edge.shopCorner;
  const {family,frame,fascia,cloth,stripe}=palette.shop;
  const finish=family==='timber' ? FINISH.shopTimber : FINISH.aluminium;
  const left=startMiter===undefined ? .10 : 0, right=edge.length-(endMiter===undefined ? .10 : 0);
  const reference=building.baseY+head;
  const low=Math.min(reference+.025,groundTop-.40), top=Math.min(low+.36,groundTop-.042);
  shopCornerCornice(data,edge,left,right,low,top,.114,fascia,finish);
  shopCornerCornice(data,edge,left,right,top-.041,top+.011,.161,frame,finish);
  if(palette.shop.detail&&top-low>.13){
    shopCornerCornice(data,edge,left,right,low+.028,low+.047,.133,palette.shop.detail.fillet,finish);
  }
  if(category&&!trimOnly){
    wall(data,edge,left+.10,right-.10,low+.033,top-.051,fascia,.115,finish,
      storefrontUv(data,edge,left+.16,right-.16,low+.042,top-.056,palette.storefrontSign,
        category==='cafe' ? 8.4 : 6.4));
  }
  let awnings=0;
  if(cloth&&stripe){
    const {bays,width}=layout;
    for(let i=0;i<bays;i+=2){
      const a=i*width+.16, b=Math.min(i+2,bays)*width-.16;
      const grade=Math.max(edge.a[1]+(edge.b[1]-edge.a[1])*a/edge.length,
        edge.a[1]+(edge.b[1]-edge.a[1])*b/edge.length);
      const attachment=low-.012;
      if(attachment-grade<2.50)continue;
      stripedShopAwning(data,edge,a,b,attachment,cloth,stripe);
      awnings++;
    }
  }
  data.shopCornerFaces??=[];
  data.shopCornerFaces.push({id:building.id,edge:edge.index,family,
    joined:startMiter!==undefined||endMiter!==undefined,trimOnly,awnings});
  data.architectureMaterials=true;
}

function timberBay(data,edge,start,end,low,high,left,right,sill){
  const oak=edge.timber, projection=.031, finish=FINISH.shopTimber;
  const under=sill-low;
  facadeBlock(data,edge,start,end,low,low+.105,projection,oak,finish);
  facadeBlock(data,edge,start,end,high-.108,high,projection,oak,finish);
  for(const [a,b] of [[left-.113,left],[right,right+.113]]){
    if(a<start||b>end)continue;
    facadeBlock(data,edge,a,b,low+.105,high-.108,projection,oak,finish);
  }
  if(under<.49||right-left<.64)return;
  facadeBlock(data,edge,left,right,sill-.067,sill,projection,oak,finish);
  const span=right-left;
  const brace=(a,b)=>{
    const bottom=low+.101,top=sill-.064,half=.052;
    data.polygon([wallPoint(edge,a-half,bottom,projection),wallPoint(edge,b-half,top,projection),
      wallPoint(edge,b+half,top,projection),wallPoint(edge,a+half,bottom,projection)],oak,finish);
  };
  brace(left+span*.12,left+span*.46);
  brace(right-span*.12,right-span*.46);
}

function roomSurface(data,triangles,from,to,color,finish,horizontal=false) {
  for(let i=from;i<to;i+=3)data.polygon(triangles.slice(i,i+3),color,finish,horizontal);
}

function paintRoom(data,{interior,edge,finish,floorTint,plaster,furniture}) {
  data.setRoofAxis(edge.a,edge.b);
  roomSurface(data,interior.floors,0,interior.floorFaces,floorTint,finish,true);
  roomSurface(data,interior.solids,0,interior.ceilingFaces,plaster,FINISH.plaster,true);
  roomSurface(data,interior.furniture,0,interior.furniture.length,furniture,FINISH.wood);
  roomSurface(data,interior.upperFloors,0,interior.upperFloors.length,floorTint,finish,true);
  roomSurface(data,interior.upperCeilings,0,interior.upperCeilings.length,plaster,FINISH.plaster,true);
  roomSurface(data,interior.rims,0,interior.rims.length,plaster,FINISH.plaster);
  if(interior.ramp){
    const {road,walls,caps,markings,board,letters}=interior.ramp;
    roomSurface(data,board,0,board.length,fadedColor(0x153448),FINISH.metal);
    roomSurface(data,letters,0,letters.length,fadedColor(0xffde81),FINISH.metal);
    roomSurface(data,road,0,road.length,fadedColor(0x85827b),FINISH.concrete,true);
    roomSurface(data,walls,0,walls.length,fadedColor(0x9b9c97),FINISH.concrete);
    roomSurface(data,caps,0,caps.length,fadedColor(0x363f42),FINISH.metal,true);
    roomSurface(data,markings,0,markings.length,fadedColor(0xf2bc42),FINISH.concrete,true);
  }
  if(interior.stairs){
    const {steps,rails}=interior.stairs;
    data.stairs.push([steps,fadedColor(0x7d6248)],[rails,fadedColor(0x584337)]);
  }
}

function addPortal(data, building, edge, left, right, dimensions, palette, use, loading, garage, approach, posts, secondary) {
  const id = doorKey(building,garage,secondary?.id);
  const { floor, lintel, ceiling, leafBottom, leafTop, leafDepth } = dimensions;
  if (!validDoorKey(id) || !approach) return false;
  const glazed = !secondary?.service&&(['public','lobby','office','retail'].includes(use) || palette.urbanModules);
  const finish = glazed || loading || building.garageAccess ? FINISH.concrete : FINISH.floorboards;
  const at = (x,y,z) => wallPoint(edge,left+x,y,z);
  const houseGarage=building.houseAccess && garage && building.typology!=='garage';
  const hasInterior=data.doors.some(portal=>portal.building===building&&portal.storeys>0);
  const interior = houseGarage||hasInterior ? null :
    planInterior(building, {at, width:right-left, floor, ceiling, use, levels:palette.levels,
      loading,terrain:data.terrain,stairBudget:data.stairBudget, furnish:!building.stationEntrances&&!building.publicEntrances&&!building.garageAccess&&!building.secondaryEntrance&&!building.publicExit,
      shelter:data.shelterEnabled&&!building.stationEntrances});
  if (interior && !interior.floorFaces) return false;
  const surfaces = [...approach.surfaces,...(interior?.floors??[]),...(interior?.upperFloors??[]),...(interior?.stairs?.ramps??[])];
  let room;
  if(interior){
    data.stairBudget-=interior.stairCollisionTriangles;
    room={interior,edge,finish,floorTint:fadedColor(finish===FINISH.floorboards?0x988977:0x8c8881),
      plaster:fadedColor(0xb8ab96,.88),furniture:fadedColor(use==='retail'?0x4b6668:0x614d3a)};
    if(!data.deferInteriors)paintRoom(data,room);
  }
  openingReveal(data,edge,left,right,floor,lintel,palette,.09);
  if(palette.domestic&&!loading&&!glazed){
    if(edge.profiled&&data.profiles.masonry>=16&&left>.095&&right<edge.length-.095){
      data.profiles.masonry-=16;
      for(const [a,b] of [[left-.072,left],[right,right+.072]])
        glazingBar(data,edge,a,b,floor+.008,lintel,.055,0,palette.trim,FINISH.stone,false);
      moulding(data,edge,left-.095,right+.095,[[lintel,0],[lintel,.068],[lintel+.098,.11],[lintel+.115,0]],
        palette.trim,FINISH.stone);
    }else{
      for (const [a,b] of [[left-.062,left],[right,right+.062]])
        wall(data,edge,a,b,floor+.008,lintel,palette.trim,.024,FINISH.stone);
      wall(data,edge,left-.062,right+.062,lintel,lintel+.071,palette.trim,.028,FINISH.stone);
    }
  }
  data.doors.push({
    id, building, hinge: at(0,floor,0), dx:edge.dx, dz:edge.dz, width:right-left, floor, ceiling, leafBottom, leafTop, leafDepth,
    interiorTop:interior?.interiorTop, roofAccess:interior?.roofAccess, cellarAccess:interior?.cellarAccess, storeys:interior?.storeys??0,
    parkingRamp:interior?.parkingRamp,approachDepth:approach.depth,
    shelter:interior?.shelter,
    ...(interior?.shelter?{shelterOpening:{edge,left}}:{}),
    room:data.deferInteriors?room:undefined,
    color: loading ? palette.shutter : glazed ? palette.shop?.frame??palette.frame : palette.finishedDoor,
    joinery: glazed&&use==='retail'&&palette.shop ? (palette.shop.family==='timber'?'shop-timber':'shop-metal') : undefined,
    glass: glazed && !loading ? palette.glass : null, loading, sliding:secondary?.sliding,
    collision: {edge:edge.index, left:edge.reverse ? 1-right/edge.length : left/edge.length,
      right:edge.reverse ? 1-left/edge.length : right/edge.length, floor, top:lintel,
      solids:[...(interior?.solids??[]),...[...approach.sides,...posts].flatMap(([a,b,c,d])=>[a,b,c,a,c,d])]},
    surfaces,
    treads:[...(approach.treads??[]),...(interior?.stairs?.treads??[])],
    treadRamps:[...(approach.treads?.length?approach.surfaces:[]),...(interior?.stairs?.ramps??[])],
  });
  return true;
}

function stationFacade(data, building, edge, top, palette) {
  const entries=building.stationEntrances.filter(entry=>entry.edge===edge.index).map(entry=>{
    const center=(edge.reverse?1-entry.fraction:entry.fraction)*edge.length;
    return {...entry,left:center-entry.width/2,right:center+entry.width/2};
  }).sort((a,b)=>a.left-b.left);
  if(!entries.length)return false;
  const low=building.baseY,forecourt=entries.some(entry=>entry.forecourt);
  data.setFacade(edge,low);
  buildFoundation(data,edge,building,palette.foundation);
  const frame=fadedColor(0x697980),glass=fadedColor(0x3d5761);
  const background=(from,to)=>{
    if(to-from<=.01)return;
    if(!forecourt){
      wall(data,edge,from,to,low,top,palette.wall,0,palette.wallFinish);
      return;
    }
    wall(data,edge,from,to,low,low+.11,frame,0,FINISH.metal);
    wall(data,edge,from,to,low+.11,top-.10,glass,0,FINISH.glass);
    wall(data,edge,from,to,top-.10,top,frame,.024,FINISH.metal);
    const panes=Math.max(1,Math.ceil((to-from)/1.52));
    for(let i=0;i<=panes;i++){
      const station=from+(to-from)*i/panes;
      wall(data,edge,Math.max(from,station-.027),Math.min(to,station+.027),low+.11,top,frame,.038,FINISH.metal);
    }
    wall(data,edge,from,to,low+2.43,low+2.49,frame,.037,FINISH.metal);
  };
  let end=0;
  for(const entry of entries){
    const {left,right,width}=entry;
    background(end,left);
    end=right;
    const dimensions=portalDimensions(low,palette.levels.roomHeight,width+.14,width,'public',false);
    if(!dimensions){background(left,right);continue;}
    const {floor,lintel}=dimensions;
    wall(data,edge,left,right,low,floor,frame,.012,FINISH.metal);
    wall(data,edge,left,right,lintel,top-.08,forecourt?glass:palette.wall,0,forecourt?FINISH.glass:palette.wallFinish);
    wall(data,edge,left,right,top-.08,top,frame,.021,FINISH.metal);
    const {at,ground}=entranceSite(data,building,edge,left,right,floor,false);
    const approach=data.doors && planEntryApproach({at,ground:entry.connected?()=>floor:ground,
      width,floor,setback:entry.connected ? .32 : 2,margin:.16,character:'public'});
    if(approach)paintApproach(data,edge,approach,palette,'public');
    const accent={...palette,glass,frame};
    if(!approach||!addPortal(data,building,edge,left,right,dimensions,accent,'public',false,false,approach,[],
      {id:entry.id,sliding:true})){
      opening(data,edge,left,right,floor,lintel,accent,'public',.56);
    }
  }
  background(end,edge.length);
  return true;
}

function facadeBlock(data, edge, left, right, low, high, depth, color, finish, slot) {
  const a = wallPoint(edge,left,low), b = wallPoint(edge,left,high);
  const c = wallPoint(edge,right,high), d = wallPoint(edge,right,low);
  const e = wallPoint(edge,left,low,depth), f = wallPoint(edge,left,high,depth);
  const g = wallPoint(edge,right,high,depth), h = wallPoint(edge,right,low,depth);
  data.polygon([e,f,g,h], color, finish, false, undefined,
    slot ? { edge, left, low, width: right-left, height: high-low, slot } : undefined);
  for (const points of [[a,b,f,e],[d,h,g,c],[b,c,g,f],[a,e,h,d]]) {
    data.polygon(points,color,finish);
  }
}

function paintApproach(data,edge,approach,palette,character) {
  const masonry=character==='house'||character==='public'&&palette.wallFinish!==FINISH.concrete;
  const stone=character==='street' ? palette.shop?.stone : undefined;
  const finish=stone ? FINISH.stoneTrim : masonry ? FINISH.stone : FINISH.concrete;
  const top=(stone??palette.trim).clone().multiplyScalar(stone||masonry ? .75 : .65);
  data.setRoofAxis(edge.a,edge.b);
  const surface=approach.apron?approach.surfaces:approach.treads;
  roomSurface(data,surface,0,surface.length,top,finish,true);
  const face=top.clone().multiplyScalar(.78);
  for (const points of approach.sides) data.polygon(points,face,finish);
  for (const points of approach.risers) data.polygon(points,face,finish);
}

function paintEntranceCover(data,edge,left,right,floor,building,palette,cover,approach) {
  const {kind,depth,extra,eave,ridge}=cover;
  const porch=kind==='porch';
  const a=left-extra,b=right+extra;
  const material=porch ? (building.roofMaterial==='tile' ? FINISH.tile : FINISH.slate) : FINISH.metal;
  const trim=porch ? fadedColor(0x5d4939) : palette.frame;
  const roof=porch ? palette.roof : palette.accent;
  data.setRoofAxis(edge.a,edge.b);
  const point=(x,y,z)=>wallPoint(edge,x,y,z);
  const roofFace=(bottom,top)=>[point(a,bottom,depth),point(b,bottom,depth),point(b,top,.005),point(a,top,.005)];
  data.polygon(roofFace(eave+.06,ridge+.06).reverse(),roof,material,true);
  data.polygon(roofFace(eave,ridge),trim,porch ? FINISH.wood : FINISH.metal,true);
  wall(data,edge,a,b,eave,eave+.06,trim,depth,FINISH.metal);
  for (const side of [a,b]) {
    const fascia=[point(side,ridge,.02),point(side,eave,depth),point(side,eave+.06,depth),point(side,ridge+.06,.02)];
    data.polygon(side===a ? fascia.reverse() : fascia,trim,material);
  }
  const posts=[];
  if(porch){
    const front=Math.min(approach.landingDepth-.035,depth-.09),back=front-.092;
    const postEnd=eave+(ridge-eave)*(1-back/depth);
    for (const x of [left+approach.left+.015,left+approach.right-.107]) {
      const base=[[x,front],[x+.092,front],[x+.092,back],[x,back]];
      for (let i=0;i<4;i++) {
        const [u,z]=base[i], [v,w]=base[(i+1)%4];
        const side=[point(u,floor+.003,z),point(u,postEnd,z),point(v,postEnd,w),point(v,floor+.003,w)];
        data.polygon(side,trim,FINISH.wood);
        posts.push(side);
      }
    }
  }else{
    for (const x of [left-extra*.55,right+extra*.55]) {
      const bracket=[point(x,eave-.27,.018),point(x,eave,depth*.79),point(x,eave+.036,depth*.73),point(x,eave-.21,.018)];
      data.polygon(bracket,trim,FINISH.metal);
      data.polygon([...bracket].reverse(),trim,FINISH.metal);
    }
  }
  return posts;
}

function swingShutter(data,edge,left,right,bottom,top,paint,hingeOnRight) {
  data.hasShutters=true;
  facadeBlock(data,edge,left,right,bottom,top,.048,paint,FINISH.paintedBoards);
  const rail=paint.clone().multiplyScalar(.76), iron=fadedColor(0x424442);
  const relief=edge.profiled&&data.profiles.joinery>=16;
  if(relief)data.profiles.joinery-=16;
  for(const height of [.21,.78]){
    const y=bottom+(top-bottom)*height;
    if(relief)glazingBar(data,edge,left+.012,right-.012,y-.035,y+.035,.079,.048,rail,FINISH.paintedRails,true);
    else wall(data,edge,left+.012,right-.012,y-.030,y+.030,rail,.064,FINISH.paintedRails);
    const hinge=hingeOnRight ? right-.018 : left+.018;
    const end=hinge+(hingeOnRight ? -.15 : .15);
    wall(data,edge,Math.min(end,hinge),Math.max(end,hinge),y-.014,y+.014,iron,relief?.082:.069,FINISH.metal);
    if(relief)glazingBar(data,edge,hinge-.014,hinge+.014,y-.058,y+.058,.093,.047,iron,FINISH.metal,false);
    else wall(data,edge,hinge-.014,hinge+.014,y-.047,y+.047,iron,.075,FINISH.metal);
  }
}

function urbanOpening(data, edge, left, right, bottom, top, palette, entrance, shop, variant, damage, interactive=false) {
  const depth = shop ? 0.08 : 0.15;
  const frame = Math.min(0.064, (right-left)*0.12, (top-bottom)*0.12);
  const frameTint = variant < 0.34 ? palette.aluminiumLight : palette.aluminiumDark;
  const lowerRail = bottom + (entrance ? 0.17 : frame);
  const glassTop = top - frame, glassLeft = left + frame, glassRight = right - frame;
  const moduleUv = shop && !entrance ? undefined : { edge, left, low: bottom, width: right-left,
    height: top-bottom, slot: entrance ? ATLAS_SLOT.door : ATLAS_SLOT.window };
  const glassUv=damage ? moduleUv ? {...moduleUv,slot:moduleUv.slot+damage} : {
    edge,left:glassLeft,low:lowerRail,width:glassRight-glassLeft,height:glassTop-lowerRail,slot:PLAIN_WINDOW_SLOT+damage,
  } : moduleUv;
  if(!interactive&&!shop&&!entrance&&edge.exterior&&!edge.partyWall)
    Object.assign(glassUv,roomBand(edge,left,right,bottom,top));
  openingReveal(data, edge, left, right, bottom, top, palette, depth);
  if(interactive){
    // A solid backing would still conceal the room once the glass is gone.
    for(const [a,b,c,d] of [[left,glassLeft,bottom,top],[glassRight,right,bottom,top],
      [glassLeft,glassRight,bottom,lowerRail],[glassLeft,glassRight,glassTop,top]])
      wall(data,edge,a,b,c,d,frameTint,-depth,FINISH.aluminium,moduleUv);
  }else wall(data, edge, left, right, bottom, top, frameTint, -depth, FINISH.aluminium, moduleUv);
  if (entrance) {
    wall(data, edge, glassLeft, glassRight, lowerRail, glassTop, palette.urbanGlass, -depth + 0.012, FINISH.glass, moduleUv);
    const handle = glassRight - 0.07;
    wall(data, edge, handle, handle + 0.024, bottom + 0.88, Math.min(top - 0.14, bottom + 1.22),
      palette.aluminiumLight, -depth + 0.052, FINISH.aluminium);
  } else {
    const mullion = glassLeft + (glassRight - glassLeft) * (variant < 0.5 ? 0.5 : 0.69);
    if(interactive){
      wall(data,edge,mullion-.023,mullion+.023,lowerRail,glassTop,frameTint,-depth,FINISH.aluminium,moduleUv);
      trackPane(data,edge,glassLeft,mullion-.023,lowerRail,glassTop,damage,true);
    }
    wall(data, edge, glassLeft, mullion - 0.023, lowerRail, glassTop, palette.urbanGlass, -depth + 0.012, FINISH.glass, glassUv);
    if(interactive)trackPane(data,edge,mullion+.023,glassRight,lowerRail,glassTop,damage,true);
    wall(data, edge, mullion + 0.023, glassRight, lowerRail, glassTop, palette.urbanGlassLight, -depth + 0.012, FINISH.glass, glassUv);
  }
  data.facadeModules++;
}

function urbanSurround(data, edge, start, end, left, right, bottom, top, ceiling, palette, entrance) {
  const leftEdge = Math.max(start + 0.03, left - 0.095), rightEdge = Math.min(end - 0.03, right + 0.095);
  const y = entrance ? top : bottom - 0.072, yTop = entrance ? Math.min(top + 0.097, ceiling - 0.025) : bottom;
  if (yTop - y < 0.045) return;
  facadeBlock(data, edge, leftEdge, rightEdge, y, yTop, entrance ? 0.18 : 0.12,
    palette.urbanStone, FINISH.concrete, ATLAS_SLOT.surround);
  data.facadeModules++;
}

function urbanCornice(data, edge, top, thickness, palette) {
  const low = top-thickness;
  wall(data, edge, 0, edge.length, low, top, palette.urbanStone, 0.046, FINISH.concrete,
    { edge, left: 0, low, width: 2.6, height: thickness, slot: ATLAS_SLOT.cornice });
  data.facadeModules++;
}

function entranceDetail(data, edge, left, right, bottom, top, maxHead, sideRoom, trim, detail) {
  const { jamb, head, overhang, depth, finish } = detail;
  const height = Math.min(head, maxHead - top - .06);
  const extra = Math.min(overhang, sideRoom);
  if (height < .06 || extra < .065) return;
  // Keep a deep canopy above the threshold. Low entrances use a shallow lintel.
  const projection = top - bottom > 2 ? depth : Math.min(.14,depth);
  facadeBlock(data, edge, left - extra,right + extra,top,top + height,projection,trim,finish);
  const side = Math.min(jamb,extra);
  if (side > .05) {
    facadeBlock(data,edge,left - side,left,bottom,top,projection,trim,finish);
    facadeBlock(data,edge,right,right + side,bottom,top,projection,trim,finish);
  }
}

// A recessed civic clock and pediment, or a hospital's blue H. Both are part
// of the cell mesh, so repeating an entrance adds no material or draw call.
function venueEntrance(data, edge, left, right, top, ceiling, palette, venue) {
  const centre=(left+right)/2, span=right-left;
  if (venue === 'hospital') {
    const size=Math.min(.48,ceiling-top-.06,span*.45);
    if (size<.18) return;
    const x=centre-size/2, y=top+.025;
    const blue=fadedColor(0x28698a), white=fadedColor(0xf1f2ea);
    facadeBlock(data,edge,x,x+size,y,y+size,.67,blue,FINISH.metal);
    for (const t of [.22,.63]) wall(data,edge,x+size*t,x+size*(t+.14),y+size*.16,y+size*.84,white,.676);
    wall(data,edge,x+size*.32,x+size*.68,y+size*.43,y+size*.56,white,.676);
  } else if (venue === 'town-hall') {
    const high=Math.min(.76,ceiling-top-.09), half=Math.min(span*.61,centre,edge.length-centre);
    if (high<.22) return;
    const pt=(x,y,d)=>wallPoint(edge,x,y,d);
    data.polygon([pt(centre-half,top,.19),pt(centre,top+high,.19),pt(centre+half,top,.19)],palette.cornice,FINISH.stone);
    const y=top+.34*high, radius=high*.265, dial=fadedColor(0xf1e5c9);
    for (let i=0;i<16;i++) {
      const a=i*Math.PI/8, b=(i+1)*Math.PI/8;
      data.polygon([pt(centre,y,.197),pt(centre+radius*Math.sin(a),y+radius*Math.cos(a),.197),
        pt(centre+radius*Math.sin(b),y+radius*Math.cos(b),.197)],dial);
    }
    const stroke=Math.max(.011,radius*.11);
    wall(data,edge,centre-stroke,centre+stroke,y,y+radius*.76,palette.door,.202);
    wall(data,edge,centre,centre+radius*.50,y-stroke,y+stroke,palette.door,.202);
  }
}

function groundFloorUse(building) {
  return building.groundFloorUse ?? (building.kind === 'commercial' ? 'retail' : 'unknown');
}

function shopPalette(frontage) {
  const {detail}=frontage;
  return {family:frontage.family,frame:fadedColor(frontage.frame),fascia:fadedColor(frontage.fascia,.86),
    stone:fadedColor(frontage.stone??0xa59c85),cloth:frontage.awning ? fadedColor(frontage.awning) : undefined,
    stripe:frontage.stripe ? fadedColor(frontage.stripe) : undefined,
    shutter:frontage.shutter ? fadedColor(frontage.shutter) : undefined,
    detail:detail&&{...detail,panel:fadedColor(detail.panel),fillet:fadedColor(detail.fillet)}};
}

function storefrontUv(data, edge, left, right, low, top, slot, aspect=STOREFRONT_ASPECT) {
  const height=top-low;
  if(slot===undefined||height<.075||right-left<.62)return undefined;
  const width=Math.min(right-left,height*aspect);
  data.storefrontSigns=(data.storefrontSigns??0)+1;
  return {edge,left:(left+right-width)*.5,low,width,height,slot};
}

function entranceBay(edge, bays, palette, building, style) {
  if (edge.entryFraction !== undefined) return Math.min(bays-1,Math.floor(edge.entryFraction*bays));
  if (edge.garageBay !== undefined) return edge.garageBay < bays/2 ? bays-1 : 0;
  const use = groundFloorUse(building);
  if (building.venue === 'town-hall' || use === 'public') return Math.floor(bays/2);
  if (use === 'retail' || style === FACADE_STYLES.house) return palette.seed%2 ? 0 : bays-1;
  return Math.floor(bays/2);
}

function balconyOpening(data,building,edge,width,left,right,bottom,top,palette,plan,variant,row) {
  if(row===1&&playableBalcony(data,building,edge,width,left,right,bottom,top,palette,plan))return;
  if(plan.family==='loggia'){
    openingReveal(data,edge,left,right,bottom,top,palette,plan.depth);
    edge={...edge,a:wallPoint(edge,0,edge.a[1],-plan.depth)};
  }
  if(palette.urbanModules)urbanOpening(data,edge,left,right,bottom,top,palette,false,false,variant,0);
  else if(palette.domestic&&plan.detailed)houseWindow(data,edge,left,right,bottom,top,palette,variant,0);
  else opening(data,edge,left,right,bottom,top,palette,'window',variant,0);
}

function balconyClashes(data,edge,layout,floor,plan){
  if(plan.family!=='projecting'&&plan.family!=='continuous')return;
  const {a,b,lip,railTop}=balconyGeometry(plan,layout,floor);
  const support=plan.modern ? plan.drainage.fall : .24;
  const bottom=lip-plan.thickness-support;
  for(const x of [a,(a+b)*.5,b]){
    const ground=edge.a[1]+(edge.b[1]-edge.a[1])*x/edge.length;
    for(const depth of [.06,plan.depth]){
      if(data.balconyGround(wallPoint(edge,x,bottom,depth),ground)>bottom-2.40)return 'vertical-clearance';
    }
  }
  if(!data.balconyStreet)return;
  const corners=[a,b].flatMap(x=>[.06,plan.depth].flatMap(depth=>
    [bottom-2.40,railTop].map(height=>wallPoint(edge,x,height,depth))));
  return data.balconyStreet.query(bounds(corners,.025)).length ? 'street-interference' : undefined;
}

function playableBalcony(data,building,edge,width,left,right,floor,lintel,palette,plan){
  if(!data.doors||plan.family!=='projecting'||building.sourceKey!=='zerana-synthetic-district/v1'||
    palette.seed%7!==0||building.storeyStep||right-left<.91||lintel-floor<1.98)return false;
  const entrance=data.doors.find(door=>door.building===building&&door.storeys>1);
  if(!entrance||data.doors.some(door=>door.building===building&&door.balcony))return false;
  const point=(x,y,z)=>wallPoint(edge,x,y,z);
  const hitsFloor=(x,z)=>{
    const origin=point(x,floor+.045,z);
    for(let i=0;i<entrance.surfaces.length;i+=3){
      const [a,b,c]=entrance.surfaces.slice(i,i+3);
      if(Math.max(Math.abs(a[1]-floor),Math.abs(b[1]-floor),Math.abs(c[1]-floor))>.007)continue;
      if(rayTriangle(origin,[0,-1,0],{a,b,c})!==null)return true;
    }
    return false;
  };
  if(![left+.15,(left+right)*.5,right-.15].every(x=>[-.12,-.58,-1.03].every(z=>hitsFloor(x,z))))return false;
  const id=doorKey(building,false,`balcony/${edge.index}/1/${plan.bays[0]}`);
  if(!validDoorKey(id))return false;
  const [a,b]=balconySpan(width,plan.bays[0],plan.bays[0],left,right,.30);
  const high=floor-.006, low=high-plan.depth*plan.slope;
  const front=plan.depth-.038, railTop=high+plan.guardHeight;
  const A=point(a,high,0),B=point(b,high,0),C=point(b,low,plan.depth),D=point(a,low,plan.depth);
  const limits=[[a+.035,0],[a+.035,front],[b-.035,front],[b-.035,0]];
  const solids=[];
  for(let i=0;i<limits.length-1;i++){
    const [x,z]=limits[i],[u,w]=limits[i+1];
    const [a,b,c,d]=[point(x,low-.01,z),point(u,low-.01,w),point(u,railTop,w),point(x,railTop,z)];
    solids.push(a,b,c,a,c,d);
  }
  openingReveal(data,edge,left,right,floor,lintel,palette,.09);
  data.doors.push({
    id,building,balcony:true,hinge:point(left,floor,0),dx:edge.dx,dz:edge.dz,width:right-left,floor,
    leafBottom:floor+.005,leafTop:lintel-.012,leafDepth:.04,ceiling:lintel,storeys:0,
    color:palette.frame,glass:palette.glass,
    collision:{edge:edge.index,left:edge.reverse?1-right/edge.length:left/edge.length,
      right:edge.reverse?1-left/edge.length:right/edge.length,floor,top:lintel,solids},
    surfaces:[A,B,C,A,C,D],
  });
  plan.mode='playable';
  plan.detailed=true;
  return true;
}

function balconyRail(data,from,to,deckY,height,color,detailed) {
  const length=Math.hypot(to[0]-from[0],to[2]-from[2]);
  if(length<.015)return;
  if(detailed){
    const {intervals,postHalf}=balconyRailSpacing(length);
    // Narrow folded uprights preserve the planner's clear spans. Every
    // eighth bar is a structural post anchored directly into the deck.
    const cost=12+4*(intervals+1);
    if(data.profiles.rails>=cost){
      data.profiles.rails-=cost;
      const axis={a:from,dx:(to[0]-from[0])/length,dz:(to[2]-from[2])/length};
      const cap=color.clone().lerp(fadedColor(0xacc0bf),.29);
      moulding(data,axis,0,length,[[height-.055,-.032],[height-.055,.032],[height-.012,.032],[height,-.032]],
        cap,FINISH.metal,true);
      glazingBar(data,axis,0,length,deckY+.06,deckY+.097,.019,-.016,color,FINISH.metal,true);
      for(let i=0;i<=intervals;i++){
        const x=length*i/intervals, support=i%8===0||i===intervals;
        const half=support?postHalf:postHalf*.54;
        const y=support?from[1]+(to[1]-from[1])*i/intervals:deckY+.097;
        glazingBar(data,axis,Math.max(0,x-half),Math.min(length,x+half),y,height-.055,
          support?.025:.014,-.014,color,FINISH.metal,false);
      }
      return;
    }
  }
  const y=Math.min(from[1],to[1]);
  const section=(a,b,low,high,inset)=>[
    [a,low],[a,high],[b,high],[b,low],
  ].map(([t,h])=>[from[0]+(to[0]-from[0])*t+inset*(to[2]-from[2])/length,
    h,from[2]+(to[2]-from[2])*t-inset*(to[0]-from[0])/length]);
  const add=(a,b,low,high,inset=0)=>data.polygon(section(a,b,low,high,inset),color,FINISH.metal);
  add(0,1,height-.044,height,.009);
  add(0,1,deckY+.04,detailed?deckY+.082:height-.044,-.006);
  if(!detailed)return;
  const {intervals:posts,postHalf}=balconyRailSpacing(length);
  const half=postHalf/length;
  for(let i=0;i<=posts;i++){
    const t=i/posts, bar=i===0||i===posts ? half : half*.54;
    add(Math.max(0,t-bar),Math.min(1,t+bar),y+.025,height-.015);
  }
  const front=section(0,1,height-.044,height,.009);
  const back=section(0,1,height-.044,height,-.029);
  data.polygon([front[1],back[1],back[2],front[2]],color,FINISH.metal);
}

function paintBalcony(data,edge,layout,floor,palette,plan) {
  if(plan.family==='terrace'){
    const color=fadedColor(0x434d52), top=floor+.015;
    for(const rim of plan.boundary){
      balconyRail(data,wallPoint(rim,0,top,-.044),wallPoint(rim,rim.length,top,-.044),
        top,top+plan.guardHeight,color,plan.detailed);
    }
    data.balconies++;
    data.balconyFamilies.terrace=(data.balconyFamilies.terrace??0)+1;
    return;
  }
  const {a,b,surface:top,lip,railTop,sides,hasDeck}=balconyGeometry(plan,layout,floor);
  const depth=plan.depth;
  const rail=fadedColor(plan.modern ? 0x434d52 : 0x393e3d);
  const slab=plan.modern ? fadedColor(0xa6a7a0) : palette.masonryTrim??palette.trim;
  const finish=plan.modern ? FINISH.concrete : FINISH.stone;
  const point=(x,y,z)=>wallPoint(edge,x,y,z);
  if(hasDeck){
    const thickness=plan.thickness;
    const A=point(a,top,0),B=point(b,top,0),C=point(b,lip,depth),D=point(a,lip,depth);
    const bottom=p=>[p[0],p[1]-thickness,p[2]];
    const [E,F,G,H]=[A,B,C,D].map(bottom);
    data.setRoofAxis(edge.a,edge.b);
    data.polygon([A,B,C,D],slab,finish,true);
    data.polygon([H,G,F,E],slab,finish,true);
    for(const face of [[H,D,C,G],[E,A,D,H],[G,C,B,F]])data.polygon(face,slab,finish);
    if(plan.detailed){
      const {outlet,fall}=plan.drainage;
      const drain=a+(b-a)*outlet;
      const zinc=fadedColor(0x69716c);
      wall(data,edge,a+.035,b-.035,lip-thickness+.026,lip-thickness+.045,zinc,depth+.003,FINISH.metal);
      wall(data,edge,drain-.024,drain+.024,lip-thickness-fall,lip-thickness+.036,zinc,depth+.009,FINISH.metal);
      if(!plan.modern)for(const x of [a+(b-a)*.22,a+(b-a)*.78]){
        facadeBlock(data,edge,x-.085,x+.085,top-thickness-.24,top-thickness,.20,slab,finish);
        facadeBlock(data,edge,x-.062,x+.062,top-thickness-.13,top-thickness,depth*.69,slab,finish);
      }
    }
  }
  for(let i=1;i<sides.length;i++){
    const [x,z]=sides[i-1],[u,w]=sides[i];
    const grade=offset=>top-(hasDeck?offset*plan.slope:0);
    balconyRail(data,point(x,grade(z),z),point(u,grade(w),w),Math.min(grade(z),grade(w)),railTop,rail,plan.detailed);
  }
  data.balconies++;
  data.balconyFamilies[plan.family]=(data.balconyFamilies[plan.family]??0)+1;
}

function entranceSite(data,building,edge,left,right,floor,garage) {
  const width=right-left;
  const at=(x,y,z)=>wallPoint(edge,left+x,y,z);
  const ground=(x,z)=>{
    const fraction=(left+x)/edge.length;
    return data.entryGround(at(x,floor,z),edge.a[1]+fraction*(edge.b[1]-edge.a[1]));
  };
  const center=at(width*.5,floor,0), outward=[edge.dz,-edge.dx];
  const setback=building.entrySetback??2;
  if(data.terrain.sourceId!=='synthetic-district-v1')return {at,ground,setback};
  const approach={center,outward,width,garage,edge};
  data.approaches.push(approach);
  const {distance}=districtApproach(data.terrain,approach);
  return {at,ground,setback:distance>0 ? Math.min(setback,distance) : setback};
}

function publicEntranceOpenings(data,building,edge,top,roomHeight) {
  const use=groundFloorUse(building), low=building.baseY;
  return edge.publicEntrances.map(entrance=>{
    const centre=edge.length*(edge.reverse?1-entrance.fraction:entrance.fraction);
    const {width}=entrance;
    const left=centre-width*.5,right=centre+width*.5;
    const dimensions=portalDimensions(low,roomHeight,edge.length,width,use,false);
    const {at,ground,setback}=entranceSite(data,building,edge,left,right,dimensions?.floor??low,false);
    const character=entryCharacter(building,use,false);
    const approach=dimensions&&planEntryApproach({at,width,floor:dimensions.floor,ground,setback,
      margin:Math.max(0,Math.min(left,edge.length-right)-.12),character});
    const floor=approach?dimensions.floor:Math.min(low+.04,ground(width*.5,0)+.035);
    const lintel=approach?dimensions.lintel:Math.min(top-.14,floor+2.27);
    return {...entrance,left,right,floor,lintel,approach,dimensions,character};
  }).filter(opening=>opening.lintel-opening.floor>=1.9).sort((a,b)=>a.left-b.left);
}

function drawPublicEntranceRow(data,building,edge,low,high,palette,bays,openings,drawBays) {
  const use=groundFloorUse(building), width=edge.length/bays;
  let attached=data.doors?.filter(door=>door.building===building).length??0;
  // Keep the entry with the legacy save key first, even on a wall with several doors.
  for(const slot of [...openings].sort((a,b)=>Number(!!b.primary)-Number(!!a.primary))){
    const {left,right,floor,lintel,approach,dimensions,character}=slot;
    const interactive=!!(data.doors&&approach&&attached<BUILDING_LIMITS.maxPublicPortalsPerBuilding&&
      addPortal(data,building,edge,left,right,dimensions,palette,use,false,false,approach,[],attached===0?undefined:slot));
    if(interactive){
      attached++;
      paintApproach(data,edge,approach,palette,character);
    }else opening(data,edge,left,right,floor,lintel,palette,'public',.5,0);
    data.publicEntranceStats.push({building:building.id,id:slot.id,edge:edge.index,
      authority:slot.authority,primary:!!slot.primary,interactive});
  }
  const fill=(left,right,bottom=low,top=high)=>wall(data,edge,left,right,bottom,top,palette.groundFloor,0,palette.groundFinish);
  let unused=0;
  for(let bay=0;bay<bays;bay++){
    const start=bay*width,end=start+width;
    const touching=openings.filter(slot=>slot.lintel>low&&slot.right+.10>start&&slot.left-.10<end);
    if(!touching.length)continue;
    if(unused<bay)drawBays(unused,bay);
    let cursor=start;
    for(const slot of touching){
      const left=Math.max(start,slot.left),right=Math.min(end,slot.right);
      if(right<=left)continue;
      fill(cursor,left);
      fill(left,right,low,slot.floor);
      fill(left,right,slot.lintel,high);
      cursor=right;
    }
    fill(cursor,end);
    unused=bay+1;
  }
  if(unused<bays)drawBays(unused,bays);
}

function drawHouseWall(data,building,edge,roof,palette,plan,remaining,ring=0) {
  const {baseY}=building;
  const {levels}=plan;
  const slotsOnEdge=(ring===0?plan.walls:plan.courtyards[ring-1])[edge.index];
  const apertures=slotsOnEdge.map(aperture=>edge.reverse?
    {...aperture,left:edge.length-aperture.right,right:edge.length-aperture.left}:aperture);
  data.setFacade(edge,baseY);
  buildFoundation(data,edge,building,palette.foundation);
  let detailed=0;
  for(let row=0;row<levels.rows;row++){
    const low=row===0?baseY:baseY+levels.first+(row-1)*levels.upper;
    const high=row===levels.rows-1?roof:baseY+levels.first+row*levels.upper;
    const coat=row===0?palette.groundFloor:palette.wall;
    const finish=row===0?palette.groundFinish:palette.wallFinish;
    let cursor=0;
    const slots=apertures.filter(aperture=>aperture.floor===row).sort((a,b)=>a.left-b.left);
    for(const aperture of slots){
      const {kind,left,right}=aperture;
      const bottom=baseY+aperture.bottom,top=baseY+aperture.top;
      if(right-left<.01||left<cursor||top>high+.001||bottom<low-.001)continue;
      wall(data,edge,cursor,left,low,high,coat,0,finish);
      wall(data,edge,left,right,low,bottom,coat,0,finish);
      wall(data,edge,left,right,top,high,coat,0,finish);
      cursor=right;
      if(kind==='window'){
        const variant=(palette.seed+edge.index*7+Math.round(left*11)+row*13)%17/17;
        if(detailed<remaining){
          houseWindow(data,edge,left,right,bottom,top,palette,variant,row===0?windowCondition(edge.conditionPhase,Math.round(left)):0);
          detailed++;
          const leaf=Math.min((right-left)*.49,left-.1,edge.length-right-.1);
          if(palette.swingShutters&&leaf>.23&&!slots.some(other=>other!==aperture&&
            other.left<right+leaf+.03&&other.right>left-leaf-.03)){
            swingShutter(data,edge,left-leaf-.025,left-.025,bottom,top,palette.swingShutters,true);
            swingShutter(data,edge,right+.025,right+leaf+.025,bottom,top,palette.swingShutters,false);
          }
        }else opening(data,edge,left,right,bottom,top,palette,'window',variant,0);
        if(aperture.guardTop!==undefined) {
          const rail=fadedColor(0x51544c);
          const railY=baseY+aperture.guardTop;
          wall(data,edge,left-.035,right+.035,railY-.032,railY,rail,.064,FINISH.metal);
          for(let offset=left+.045;offset<right;offset+=.105)
            wall(data,edge,offset-.008,offset+.008,bottom,railY,rail,.068,FINISH.metal);
        }
        continue;
      }
      const garage=kind==='garage', use=aperture.service?'residential':groundFloorUse(building);
      let installed=false;
      if(data.doors&&!aperture.decorative){
        const {at,ground,setback:primarySetback}=entranceSite(data,building,edge,left,right,bottom,garage);
        const setback=garage?Math.min(2,primarySetback):kind==='secondary'?building.secondaryEntrance?.setback??primarySetback:primarySetback;
        const character=entryCharacter(building,use,garage);
        const margin=Math.max(0,Math.min(left,edge.length-right,
          ...slots.filter(other=>other!==aperture).map(other=>other.right<=left?left-other.right:other.left-right))-.07);
        let cover=kind==='entry'?planEntryCover({building,use,character,head:top,ceiling:high,setback,margin}):null;
        const options={at,width:right-left,floor:bottom,ground,setback,margin,character,garage};
        let approach=planEntryApproach({...options,porch:cover?.kind==='porch'});
        if(!approach&&cover?.kind==='porch'){cover=null;approach=planEntryApproach(options);}
        if(approach)paintApproach(data,edge,approach,palette,character);
        const posts=cover&&approach?paintEntranceCover(data,edge,left,right,bottom,building,palette,cover,approach):[];
        const d=aperture.dimensions;
        const dimensions={...d,floor:bottom,lintel:top,ceiling:baseY+d.ceiling,
          leafBottom:baseY+d.leafBottom,leafTop:baseY+d.leafTop};
        installed=addPortal(data,building,edge,left,right,dimensions,palette,use,garage,garage,approach,posts,
          kind==='secondary'?{...aperture,id:aperture.marker}:undefined);
      }
      if(!installed)opening(data,edge,left,right,bottom,top,palette,garage?'loading':'door',0,0);
    }
    wall(data,edge,cursor,edge.length,low,high,coat,0,finish);
  }
  cornice(data,edge,roof-.09,roof,palette.cornice,.035);
  return detailed;
}

function rowFacade(data, edge, low, high, bays, palette, building, floor, style, roomHeight, windows, first = 0, last = bays, balconies) {
  const storey = high - low;
  const width = edge.length / bays;
  const mappedUse=groundFloorUse(building);
  const corner=edge.shopCorner&&!edge.shopCorner.trimOnly;
  const groundFloor=corner ? 'retail' : mappedUse;
  const front = floor === 0 && edge.isEntrance;
  const { seed, composition } = palette;
  const rhythm = WINDOW_RHYTHMS[composition?.rhythm ?? 0];
  const balconyGroups=balconies?.get(floor-Number(building.minHeightMeters!==undefined));
  const domestic = style === FACADE_STYLES.house;
  const entryBay = entranceBay(edge, bays, palette, building, style);
  const shop = floor === 0 && (corner || edge.isEntrance || edge.shopFront) && (groundFloor === 'retail'||palette.flatiron);
  const wallTint = floor === 0 ? palette.groundFloor : palette.wall;
  const finish = floor === 0 ? palette.groundFinish : palette.wallFinish;
  for (let bay = first; bay < last; bay++) {
    const start = bay * width, end = start + width;
    const garage = floor === 0 && bay === edge.garageBay;
    const secondary=floor===0&&bay===edge.secondaryBay ? edge.secondaryAccess : undefined;
    const entrance = front && bay === entryBay || !!secondary;
    const closed=edge.shopCorner?.family==='shutter';
    const sealed=closed&&entrance&&!secondary&&mappedUse==='retail';
    const portalBay = entrance&&!sealed || garage;
    const portalUse=secondary?.service ? 'residential' : mappedUse;
    const loading = garage || entrance && ['loading','service'].includes(portalUse) && width >= 2.1;
    const publicDoor = entrance && ['retail','office','lobby','public'].includes(portalUse);
    const frontage=shop&&!secondary?.service&&!loading&&!(closed&&portalBay) ? palette.shop : undefined;
    const streetShop=shop&&!secondary?.service&&!loading ? edge.streetModules?.shop : undefined;
    const modularRow = palette.urbanModules && !frontage && !loading&&!secondary?.service;
    const nominalWidth = garage ? Math.min(3,width-.34) : entrance ? Math.min(width*(loading ? .84 : shop ? .85 : publicDoor ? .72 : .59),
      loading ? 5.2 : publicDoor ? 2.15 : modularRow ? 1.46 : 1.08) :
      windows && (!windows.parity || bay%2===windows.parity-1) ? windows.width : 0;
    const dimensions = portalBay && data.doors ? portalDimensions(low,roomHeight,width,nominalWidth,portalUse,loading) : null;
    const openingWidth = dimensions?.width ?? nominalWidth;
    const band = portalBay ? facadeDoorBand(storey,roomHeight,portalUse,loading) : windows;
    if (!band || band.top-band.bottom < .50 || openingWidth < .42) {
      wall(data,edge,start,end,low,high,wallTint,0,finish);
      continue;
    }
    const margin = Math.min(.18,(width-openingWidth)*.5);
    const shift = !shop && !portalBay ? rhythm[bay % rhythm.length] : 0;
    const fraction = garage ? edge.garageFraction : secondary?.fraction ?? (entrance ? edge.entryFraction : undefined);
    const target = fraction === undefined ? start+width*(.5+shift) : fraction*edge.length;
    const left = Math.min(end-margin-openingWidth,Math.max(start+margin,target-openingWidth*.5));
    const right = left + openingWidth;
    const balcony=balconyGroups?.find(group=>group.bays.includes(bay));
    const bottom = dimensions?.floor ?? low+(sealed ? .07 : balcony?.threshold ?? band.bottom);
    const top = dimensions?.lintel ?? low+band.top;
    const clearance=Math.max(0,Math.min(left-start,end-right)-.025);
    const variant = ((seed + bay * 7 + floor * 11 + Math.floor(edge.length * 13)) % 17) / 17;
    const damage=floor===0&&!portalBay ? windowCondition(edge.conditionPhase,bay) : 0;
    const signTop=Math.min(high-.1,top+.38);
    const grade=Math.max(low,edge.a[1]+(edge.b[1]-edge.a[1])*start/edge.length,
      edge.a[1]+(edge.b[1]-edge.a[1])*end/edge.length);
    const awning=!edge.shopCorner&&(frontage ? !!frontage.cloth&&signTop-grade>2.56&&top-grade>2.30 :
      shop&&palette.seed%3===0&&signTop-building.baseY>2.55&&!palette.masonryShop);

    wall(data, edge, start, left, low, high, wallTint, 0, finish);
    wall(data, edge, right, end, low, high, wallTint, 0, finish);
    const runoff=!portalBay&&!shop&&bottom-low>.001 ?
      {edge,station:left+openingWidth*(variant<.5 ? .22 : .78),sill:bottom,reach:Math.min(.86,bottom-low)} : undefined;
    wall(data, edge, left, right, low, bottom, wallTint, 0, finish, undefined, runoff);
    wall(data, edge, left, right, top, high, wallTint, 0, finish);
    let portal=false;
    if (portalBay) {
      const {at,ground,setback:primarySetback}=entranceSite(data,building,edge,left,right,bottom,garage);
      const setback=secondary?.setback??primarySetback;
      const character=secondary?.service?'service':entryCharacter(building,groundFloor,loading);
      const coverTop=top+(shop ? .36 : building.venue==='hospital' ? .43 : style.entrance?.head??0);
      let cover=entrance&&!secondary&&!loading&&!awning&&!frontage ? planEntryCover({building,use:groundFloor,character,
        head:coverTop,ceiling:high,setback,margin:clearance}) : null;
      const options={at,width:openingWidth,floor:bottom,ground,setback,margin:clearance,character,garage};
      let approach=planEntryApproach({...options,porch:cover?.kind==='porch'});
      if(!approach&&cover?.kind==='porch'){
        cover=null;
        approach=planEntryApproach(options);
      }
      if (approach) paintApproach(data,edge,approach,palette,character);
      const posts=cover&&approach ? paintEntranceCover(data,edge,left,right,bottom,building,palette,cover,approach) : [];
      if (dimensions) portal=addPortal(data,building,edge,left,right,dimensions,palette,portalUse,loading,garage,approach,posts,secondary);
    }
    const opticalWindow=!modularRow&&!portalBay&&!shop&&palette.domestic;
    const urbanPane=!!data.doors&&floor===0&&modularRow&&!portalBay&&!balcony&&!shop;
    if (balcony) {
      balconyOpening(data,building,edge,width,left,right,bottom,top,palette,balcony,variant,floor);
      if(bay===balcony.bays[0])paintBalcony(data,edge,{width,windows:{width:nominalWidth},rhythm:composition?.rhythm??0},low,palette,balcony);
    } else if ((streetShop||frontage)&&!portalBay&&openingWidth>=.72) {
      detailedShopDisplay(data,edge,left,right,bottom,top,streetShop?{...palette,shop:streetShop}:palette,variant,damage,bay);
    } else if (shop&&!portalBay&&!modularRow&&openingWidth>=.72) {
      shopDisplay(data,edge,left,right,bottom,top,palette,variant,damage);
    } else if (modularRow) {
      if (!portal) urbanOpening(data, edge, left, right, bottom, top, palette, entrance, shop, variant,damage,urbanPane);
      if (!shop || entrance) urbanSurround(data, edge, start, end, left, right, bottom, top, high, palette, entrance);
    } else if (opticalWindow) {
      houseWindow(data,edge,left,right,bottom,top,palette,variant,damage);
    } else if (!portal) {
      opening(data, edge, left, right, bottom, top, palette,
        loading ? 'loading' : publicDoor ? 'public' : entrance ? 'door' : shop ? 'shop' : 'window', variant,damage);
    }
    if (data.doors && floor===0 && !portalBay && !opticalWindow && !urbanPane && !((streetShop||frontage)&&openingWidth>=.72)) {
      wall(data,edge,left,right,bottom,top,palette.trim,-.161);
      wall(data,edge,left+.05,right-.05,bottom+.05,top-.05,palette.glass,-.165,FINISH.glass);
      const middle=(left+right)/2;
      wall(data,edge,middle-.018,middle+.018,bottom+.04,top-.04,palette.trim,-.17);
    }
    if (!portalBay && !shop && palette.swingShutters && style===FACADE_STYLES.house) {
      const leaf=Math.min(openingWidth*.49,left-start-.07,end-right-.07);
      if(leaf>.23){
        swingShutter(data,edge,left-leaf-.025,left-.025,bottom,top,palette.swingShutters,true);
        swingShutter(data,edge,right+.025,right+leaf+.025,bottom,top,palette.swingShutters,false);
      }
    }
    if (domestic && !portalBay && !shop && building.profile==='japanese' && openingWidth>.8) {
      for(const fraction of [.3,.7]){
        const x=left+openingWidth*fraction;
        wall(data,edge,x-.025,x+.025,bottom,top,palette.trim,.047,FINISH.wood);
      }
    }
    if (domestic && !garage && !shop && building.profile==='maghreb') {
      facadeBlock(data,edge,left-.08,right+.08,top,Math.min(high,top+.10),.085,palette.trim,finish);
    }
    const lettering=entrance&&!edge.canopySign&&secondary?.id!=='crossing'?palette.storefrontSign:undefined;
    if(palette.flatiron&&shop){
      // Carved stone plinths stop short of the adjoining bronze frames.
      const half=Math.min(.18,clearance-.085);
      if(half>.06)for(const [a,b] of [[start,start+half],[end-half,end]]){
        facadeBlock(data,edge,a,b,low,low+.50,.17,palette.trim,FINISH.stoneTrim);
        facadeBlock(data,edge,a,b,low+.50,high-.22,.12,palette.wall,FINISH.cutStone);
      }
    }
    if (streetShop||frontage) {
      const design=streetShop?{...palette,shop:streetShop}:palette;
      const canopy=streetShop ? !portalBay&&!!streetShop.cloth&&grade+2.56<signTop&&grade+2.30<top : awning;
      shopSurround(data,edge,start,end,left,right,bottom,top,signTop,design,lettering,portalBay,canopy);
      data.shopFrontages??={timber:0,aluminium:0,shutter:0};
      data.shopFrontages[design.shop.family]++;
    } else if (shop&&!edge.shopCorner) {
      if(awning){
        const x0=start+.02,x1=end-.02, lip=signTop-.26;
        if(edge.profiled&&data.profiles.shops>=28&&lip-grade>2.21){
          data.profiles.shops-=28;
          moulding(data,edge,x0,x1,[[signTop-.034,0],[lip-.035,.848],[lip,.848],[signTop,0]],
            palette.accent,FINISH.awning);
          for(const x of [x0+.055,x1-.055])
            moulding(data,edge,x-.022,x+.022,[[lip-.055,0],[lip-.075,.814],[lip-.03,.814],[lip+.004,0]],
              palette.shopJoinery,FINISH.metal);
        }else data.polygon([wallPoint(edge,x0,lip,.85),wallPoint(edge,x0,signTop,.04),
          wallPoint(edge,x1,signTop,.04),wallPoint(edge,x1,lip,.85)],palette.accent);
        wall(data,edge,x0,x1,lip-.09,lip,palette.accent,.85,FINISH.smooth,
          storefrontUv(data,edge,x0,x1,lip-.09,lip,lettering));
      }
      const leftPanel=start+.055,rightPanel=end-.055,lowPanel=top+.025;
      if(!palette.masonryShop||lettering){
        wall(data,edge,leftPanel,rightPanel,lowPanel,signTop,palette.accent,.055,FINISH.smooth,
          storefrontUv(data,edge,leftPanel,rightPanel,lowPanel,signTop-.04,awning?undefined:lettering));
      }
      wall(data,edge,start+.01,end-.01,signTop-.044,signTop,
        palette.masonryShop?palette.shopJoinery:palette.trim,.061,FINISH.aluminium);
    }
    if(edge.order&&!balcony&&!portalBay)
      dressBay(data,edge,left,right,bottom,top,low,high,floor,palette);
    if(floor>0&&edge.timber&&!balcony)timberBay(data,edge,start,end,low,high,left,right,bottom);
    if(floor>0&&edge.shopCorner?.detail&&!edge.streetRelief&&!portalBay){
      fittedWindowTrim(data,edge,left,right,bottom,top,high,palette.shop.stone,!!balcony);
    }
    if (publicDoor && !shop && style.entrance) {
      entranceDetail(data,edge,left,right,bottom,top,high,left - start - .04,palette.trim,style.entrance);
    }
    if (entrance && !secondary && building.venue && publicDoor) venueEntrance(data,edge,left,right,top,high,palette,building.venue);
  }
}

function recessedWindowRow(data,building,edge,bottom,storey,layout,palette,first,last,phase,row,balconies){
  const {width,windows,color,finish,rhythm}=layout;
  const sill=bottom+windows.bottom,head=bottom+windows.top;
  const shifts=WINDOW_RHYTHMS[rhythm];
  const start=first*width,end=last*width;
  wall(data,edge,start,end,head,bottom+storey,color,0,finish);
  let cursor=start, apron=start;
  for(let bay=first;bay<last;bay++){
    if(windows.parity&&bay%2!==windows.parity-1)continue;
    const [left,right]=windowSpan(width,windows.width,shifts,bay);
    wall(data,edge,cursor,left,sill,head,color,0,finish);
    const variant=((palette.seed+bay*7+row*11+Math.floor(edge.length*13))%17)/17;
    const damage=phase===undefined?0:windowCondition(phase,bay);
    const balcony=balconies?.get(row)?.find(group=>group.bays.includes(bay));
    const windowBottom=balcony ? bottom+balcony.threshold : sill;
    if(balcony){
      wall(data,edge,apron,left,bottom,sill,color,0,finish);
      wall(data,edge,left,right,bottom,windowBottom,color,0,finish);
      apron=right;
      balconyOpening(data,building,edge,width,left,right,windowBottom,head,palette,balcony,variant,row);
      if(bay===balcony.bays[0])paintBalcony(data,edge,layout,bottom,palette,balcony);
    }else if(palette.urbanModules){
      urbanOpening(data,edge,left,right,sill,head,palette,false,false,variant,damage);
      windowSill(data,edge,left,right,sill,head,palette);
    }else opening(data,edge,left,right,sill,head,palette,'window',variant,damage);
    if(edge.order&&!balcony)
      dressBay(data,edge,left,right,sill,head,bottom,bottom+storey,row,palette);
    if(row>0&&edge.timber&&!balcony)timberBay(data,edge,bay*width,(bay+1)*width,bottom,bottom+storey,left,right,sill);
    if(row>0&&edge.shopCorner?.detail&&!edge.streetRelief){
      fittedWindowTrim(data,edge,left,right,windowBottom,head,bottom+storey,fadedColor(edge.shopCorner.stone),!!balcony);
    }
    cursor=right;
  }
  wall(data,edge,apron,end,bottom,sill,color,0,finish);
  wall(data,edge,cursor,end,sill,head,color,0,finish);
}

// The same cross-section follows even the short chords of a rounded corner.
// Back faces are buried inside the wall. The underside is darker than the lip.
function stoneCourse(data,edge,y,height,depth,palette){
  const end=(p,[x,z]=[edge.dz,-edge.dx])=>[
    [p[0],y-height,p[2]],
    [p[0]+x*depth,y-height*.58,p[2]+z*depth],
    [p[0]+x*depth,y,p[2]+z*depth],
    [p[0],y,p[2]],
  ];
  const a=end(edge.a,edge.startNormal),b=end(edge.b,edge.endNormal);
  for(let i=0;i<3;i++)data.polygon([a[i],a[i+1],b[i+1],b[i]],i===0?palette.reveal:palette.trim,FINISH.stoneTrim);
}

// Add depth along the actual bay divisions without covering openings. The
// landmark has a separate, bounded number of chords and storeys. Neighbouring
// towers share a per-cell allowance for projecting piers and cornices.
function towerRelief(data,edge,palette,floorY,layout){
  const {rows}=palette.levels;
  const {flatiron,wall,trim}=palette;
  const top=floorY(rows);
  const pierWidth=Math.min(.38,(layout.width-(layout.windows?.width??layout.width))*.58);
  const piers=pierWidth>.13&&layout.rhythm===0&&layout.width>1.5;
  if(!flatiron){
    const cost=30+(piers?10*(layout.bays-1):0);
    if(edge.length<3||data.towerBudget<cost)return false;
    data.towerBudget-=cost;
    facadeBlock(data,edge,0,edge.length,top-.36,top-.18,.16,wall,FINISH.stoneTrim);
    facadeBlock(data,edge,0,edge.length,top-.18,top,.34,trim,FINISH.stoneTrim);
    facadeBlock(data,edge,0,edge.length,floorY(1)-.16,floorY(1),.23,trim,FINISH.stoneTrim);
  }else{
    for(const level of [1,2,4,rows-3,rows-1]){
      stoneCourse(data,edge,floorY(level),level===1 ? .22 : .38,level===1 ? .32 : .53,palette);
    }
    stoneCourse(data,edge,top-.42,.33,.52,palette);
    stoneCourse(data,edge,top,.42,1.04,palette);
    const step=layout.width;
    // Keep the bases and capitals above head height, clear of the door swing.
    if(step>1.8)for(let i=1;i<layout.bays;i++){
      const x=i*step;
      facadeBlock(data,edge,x-.20,x+.20,floorY(1),floorY(2)-.38,.26,trim,FINISH.stoneTrim);
      facadeBlock(data,edge,x-.32,x+.32,floorY(2)-.65,floorY(2)-.38,.38,trim,FINISH.stoneTrim);
    }
  }
  if(piers)for(let i=1;i<layout.bays;i++){
    const x=layout.width*i,half=pierWidth*.5;
    facadeBlock(data,edge,x-half,x+half,floorY(flatiron?2:1),top-(flatiron ? .75 : .36),
      flatiron ? .21 : .12,flatiron?trim:wall,FINISH.stoneTrim);
    if(flatiron){
      facadeBlock(data,edge,x-half-.08,x+half+.08,floorY(rows-3),floorY(rows-1)-.38,.32,wall,FINISH.stoneTrim);
      facadeBlock(data,edge,x-half-.14,x+half+.14,floorY(rows-1)-.7,floorY(rows-1)-.38,.44,trim,FINISH.stoneTrim);
    }
  }
  return true;
}

function buildFacade(data, building, edge, top, palette, style, remainingBays, levels, recessed, balconyContext) {
  const { baseY, profile } = building;
  const raised=building.minHeightMeters!==undefined;
  const { composition } = palette;
  const { rows, first:groundStorey, upper, roomHeight } = levels;
  const floorY = floor => floor === 0 ? baseY : floor === rows ? top : baseY + groundStorey + (floor-1)*upper;
  const publicOpenings=edge.publicEntrances?.length ? publicEntranceOpenings(data,building,edge,floorY(1),roomHeight) : [];
  data.setFacade(edge,baseY);
  if (!raised) buildFoundation(data, edge, building, palette.foundation,publicOpenings);
  if(building.windowlessShaft||edge.partyWall&&edge.partyWallHeight===undefined){
    wall(data,edge,0,edge.length,baseY,top,palette.wall,0,palette.wallFinish);
    return 0;
  }
  if(palette.hall&&edge.exterior&&!edge.partyWall&&!edge.isEntrance&&!edge.secondaryAccess&&
      !edge.publicEntrances?.length&&!edge.shopFront&&edge.length>=5.4&&edge.length<=64&&data.hallBudget>0){
    // Keep all door-bearing edges on the ordinary portal path.
    data.hallBudget--;
    wall(data,edge,0,edge.length,baseY,top,palette.wall,0,FINISH.cutStone);
    const grade=Math.max(edge.a[1],edge.b[1])-baseY;
    hallPanels(edge.length,top-baseY,grade,true,(vertices,tint)=>{
      data.polygon(vertices.map(([x,y,d])=>wallPoint(edge,x,y+baseY,d)),fadedColor(tint),
        tint>0x808080?FINISH.stoneTrim:FINISH.smooth);
    });
    return 0;
  }
  const regionalSpacing = style !== FACADE_STYLES.house ? 1 : profile === 'japanese' ? .82 : profile === 'maghreb' ? 1.14 : 1;
  const spacing = palette.flatiron ? 4.12 : style.bay * regionalSpacing * (composition?.bay ?? 1);
  const desiredBays=Math.round(edge.length/spacing);
  // Keep the lobby and its entrance on the ground-floor bay grid. Wide
  // towers can then carry narrower, human scale windows above the podium.
  let bays = Math.max(1,Math.min(MAX_BAYS_PER_EDGE,desiredBays));
  if(edge.crossingDoor)bays=Math.min(bays,Math.max(1,Math.floor(edge.length/2.70)));
  if (edge.isEntrance && building.venue === 'town-hall' && bays%2 === 0) bays--;
  if(edge.garageFraction!==undefined&&roomHeight>=2.40){
    const fraction=edge.garageFraction;
    const fit=Math.min(bays,Math.floor(edge.length/2.70));
    const ground=edge.a[1]+(edge.b[1]-edge.a[1])*fraction;
    if(fit>=(edge.isEntrance ? 2 : 1)&&baseY+.018-ground<=.09){
      const garageBay=Math.min(fit-1,Math.floor(fraction*fit));
      if(!edge.isEntrance||edge.entryFraction===undefined||entranceBay(edge,fit,palette,building,style)!==garageBay){
        bays=fit;
        edge={...edge,garageBay};
      }
    }
  }
  if(edge.secondaryAccess&&roomHeight>=2.40&&(!data.doors||data.doors.at(-1)?.building===building)){
    const secondaryBay=Math.min(bays-1,Math.floor(edge.secondaryAccess.fraction*bays));
    if(secondaryBay!==edge.garageBay)edge={...edge,secondaryBay};
  }
  const bayWidth = edge.length / bays;
  const upperSpacing=neighborhoodBaySpacing(building.neighborhood);
  const desiredUpperBays=Math.round(edge.length/(palette.flatiron?2.45:spacing*upperSpacing));
  const upperBays=palette.highRise ? Math.max(bays,Math.min(MAX_TOWER_BAYS_PER_EDGE,desiredUpperBays)) :
    upperSpacing===1 ? bays : Math.max(1,Math.min(MAX_BAYS_PER_EDGE,desiredUpperBays));
  const upperBayWidth=edge.length/upperBays;
  const corner=edge.shopCorner&&!edge.shopCorner.trimOnly;
  const use = corner ? 'retail' : groundFloorUse(building);
  const shop = (use === 'retail'||palette.flatiron) && (corner || edge.isEntrance || edge.shopFront);
  const domestic = style === FACADE_STYLES.house;
  const side = edge.face==='side';
  const rear = edge.face==='rear';
  const parity = side && domestic ? 1+(palette.seed+edge.index)%2 : 0;
  const windowStyle = {
    sill:(composition?.sill ?? style.sill)+(side ? .11 : rear ? -.04 : 0),
    lintel:composition?.lintel ?? style.lintel, domestic,
    tall:!shop && (style === FACADE_STYLES.industrial || style === FACADE_STYLES.service ||
      rows === 1 && (style === FACADE_STYLES.religious || style === FACADE_STYLES.recreation)),
  };
  const regularWidth = width=>Math.min(width*style.width*(composition?.width ?? 1)*(side ? .75 : rear ? .91 : 1),
    width-.28,domestic ? 1.55 : 3.5);
  const groundWidth = shop ? Math.min(bayWidth*.85,bayWidth-.28,3.5) : regularWidth(bayWidth);
  const upperWidth=palette.flatiron ? Math.min(1.74,upperBayWidth*.68) : regularWidth(upperBayWidth);
  const groundBand = palette.flatiron&&shop ? {bottom:.24,top:Math.min(3.43,groundStorey-.68)} :
    facadeWindowBand(groundStorey,raised?windowStyle:{...windowStyle,roomHeight,use,shop});
  const upperBand = palette.flatiron ? {bottom:upper*.18,top:upper*.81} : rows > 1 ? facadeWindowBand(upper,windowStyle) : null;
  const groundWindows = groundBand && groundWidth >= .42 ? {...groundBand,width:groundWidth,parity:shop ? 0 : parity} : null;
  const upperWindows = upperBand && upperWidth >= .42 ? {...upperBand,width:upperWidth,parity} : null;
  const rhythm = composition?.rhythm ?? 0;
  const groundLayout={width:bayWidth,bays,windows:groundWindows,rhythm:shop?0:rhythm,
    color:raised?palette.wall:palette.groundFloor,finish:raised?palette.wallFinish:palette.groundFinish};
  const upperLayout={width:upperBayWidth,bays:upperBays,windows:upperWindows,rhythm,color:palette.wall,finish:palette.wallFinish};
  const balconies=balconyContext?.terrace ? terraceRow(groundLayout,data.balconyProfile,balconyContext.terrace,
    bay=>balconyTerraceFits(balconyContext.podium,edge,groundLayout,bay)) : balconyContext&&balconyRows(building,
    edge,upperLayout,levels,balconyContext,data.balconyProfile,bay=>balconyRecessFits(building,edge,upperLayout,bay));
  if(balconies?.size){
    for(const [floor,groups] of balconies)for(const plan of groups){
      plan.detailed=data.balconyDetailBuildings.has(building.id);
      const conflict=balconyClashes(data,edge,upperLayout,floorY(floor),plan);
      if(conflict){
        Object.assign(plan,{family:'bay-guard',depth:data.balconyProfile.bayGuardDepth,
          bays:[plan.bays[0]],slope:0,drainage:undefined,fallback:conflict});
      }
    }
    data.balconyPlans.push({building:building.id,edge:edge.index,rows:balconies});
  }
  const canDetail = edge.exterior && !edge.partyWall && groundStorey > 1.55 && (bayWidth > 1.08 || (data.doors && edge.isEntrance && bayWidth >= .97));
  const detailRows = canDetail&&remainingBays>=bays
    ? Math.min(palette.flatiron ? 1 : rows,1+Math.floor((remainingBays-bays)/upperBays)) : 0;
  const groundFloorTop = floorY(1);
  if(shop&&detailRows&&groundWindows&&shopCanopy(data,edge,building,edge.streetModules?.shop??palette.shop,bays,
    baseY+groundWindows.top,groundFloorTop,entranceBay(edge,bays,palette,building,style),palette.storefrontSign)){
    edge={...edge,canopySign:true};
  }
  for (let floor = Number(publicOpenings.length>0); floor < detailRows; floor++) {
    rowFacade(data, edge, floorY(floor), floorY(floor+1), floor === 0 ? bays : upperBays, palette, building, floor+Number(raised), style,roomHeight,
      floor === 0 ? groundWindows : upperWindows,0,floor === 0 ? bays : upperBays,balconies);
  }
  const gridPanel = (bottom, ceiling, count, layout, first, last) => {
    if (count <= 0 || first >= last) return;
    const {width,windows,color,finish,rhythm}=layout;
    const storey=(ceiling-bottom)/count;
    const phase=layout===groundLayout ? edge.conditionPhase : undefined;
    const grid = windows && (edge.exterior || palette.urbanModules) && width > (palette.flatiron ? .6 : 1.08)
      ? { first, columns:last-first, rows:count, width:windows.width/width, urban:palette.urbanModules, rhythm, parity:windows.parity,
        damage:phase!==undefined,bottom:phase===undefined ? Math.round(65535*windows.bottom/storey) : Math.round(4095*windows.bottom/storey)*16+phase,
        top:Math.round(65535*windows.top/storey) } : undefined;
    const start = first * width, end = last * width;
    if(!grid){
      wall(data,edge,start,end,bottom,ceiling,color,0,finish);
      return;
    }
    data.polygon([wallPoint(edge,start,bottom),wallPoint(edge,start,ceiling),wallPoint(edge,end,ceiling),
      wallPoint(edge,end,bottom)],color,finish,false,grid);
  };
  const panel = (bottom, ceiling, count, layout, first = 0, last = layout.bays, firstRow = 0) => {
    if (count <= 0 || first >= last) return;
    const {width,windows}=layout;
    const storey=(ceiling-bottom)/count;
    const phase=layout===groundLayout ? edge.conditionPhase : undefined;
    let modeledRows=0;
    if(recessed&&edge.exterior&&!edge.partyWall&&!(shop&&layout===groundLayout)&&windows&&(width>1.08||edge.narrowSash)){
      const bays=last-first;
      const openings=windows.parity ? Math.floor((bays+Number(first%2===windows.parity-1))/2) : bays;
      if(openings){
        modeledRows=Math.max(0,Math.min(count,Math.floor((recessed.top-bottom)/storey+1e-6),Math.floor(recessed.remaining/openings)));
        for(let i=0;i<modeledRows;i++)
          recessedWindowRow(data,building,edge,bottom+i*storey,storey,layout,recessed.palette,first,last,phase,firstRow+i,balconies);
        recessed.remaining-=modeledRows*openings;
        data.recessedBays+=modeledRows*openings;
      }
    }
    // Keep a modeled door behind every balcony, even when the adjoining bays use the shader.
    if(balconies?.size&&(layout===upperLayout||balconyContext?.terrace)){
      for(const [floor,groups] of balconies){
        const row=floor-firstRow;
        if(row<modeledRows||row>=count)continue;
        const low=bottom+row*storey;
        gridPanel(bottom+modeledRows*storey,low,row-modeledRows,layout,first,last);
        let cursor=first;
        for(const group of groups){
          const from=group.bays[0],to=group.bays.at(-1)+1;
          if(from<first||to>last)continue;
          gridPanel(low,low+storey,1,layout,cursor,from);
          recessedWindowRow(data,building,edge,low,storey,layout,recessed?.palette??palette,from,to,phase,floor,balconies);
          cursor=to;
        }
        gridPanel(low,low+storey,1,layout,cursor,last);
        modeledRows=row+1;
      }
    }
    gridPanel(bottom+modeledRows*storey,ceiling,count-modeledRows,layout,first,last);
  };
  if (edge.partyWall) {
    const row=rows>1 ? Math.min(rows,1+Math.max(0,Math.ceil((edge.partyWallHeight-groundStorey)/upper))) : 1;
    const exposed=floorY(row);
    wall(data,edge,0,edge.length,baseY,exposed,palette.wall,0,palette.wallFinish);
    panel(exposed,top,rows-row,upperLayout);
    if (row<rows) wall(data,edge,0,edge.length,top-.12,top,palette.cornice,.046);
    return 0;
  }
  let partialBays = 0;
  if(publicOpenings.length){
    drawPublicEntranceRow(data,building,edge,baseY,groundFloorTop,palette,bays,publicOpenings,(from,to)=>{
      if(detailRows)rowFacade(data,edge,baseY,groundFloorTop,bays,palette,building,0,style,roomHeight,groundWindows,from,to);
      else panel(baseY,groundFloorTop,1,groundLayout,from,to);
    });
  }else if (!detailRows) {
    // A dense cell can still model its mapped entrance without stretching the
    // ground-floor windows or changing their rhythm on the floor above.
    if (canDetail && (edge.isEntrance || edge.shopFront)) {
      const reservedGarage=edge.garageBay===undefined ? 0 : 1;
      partialBays = Math.min(bays, Math.max(data.doors && edge.isEntrance ? 1 : 0,remainingBays-reservedGarage));
    }
    const entry = entranceBay(edge, bays, palette, building, style);
    const start = Math.max(0, Math.min(bays-partialBays, entry-Math.floor(partialBays/2)));
    const drawn=new Set(Array.from({length:partialBays},(_,i)=>start+i));
    if(edge.garageBay!==undefined)drawn.add(edge.garageBay);
    if(edge.secondaryBay!==undefined)drawn.add(edge.secondaryBay);
    partialBays=drawn.size;
    if(canDetail&&corner&&groundWindows)for(let bay=0;bay<bays;bay++)drawn.add(bay);
    if(canDetail&&edge.streetModules?.shop&&groundWindows?.width>=.72){
      // Spend the street's extra mesh budget only on displays. The normal
      // door and garage budget stays identical on this wall and its neighbours.
      for(let bay=0;bay<bays&&data.streetDisplayBudget>0;bay++){
        if(drawn.has(bay)||(edge.isEntrance&&bay===entry))continue;
        drawn.add(bay);
        data.streetDisplayBudget--;
      }
    }
    const groundPanel=(from,to)=>panel(baseY,groundFloorTop,1,groundLayout,from,to);
    let cursor=0;
    for(const bay of [...drawn].sort((a,b)=>a-b)){
      groundPanel(cursor,bay);
      rowFacade(data,edge,baseY,groundFloorTop,bays,palette,building,0,style,roomHeight,groundWindows,bay,bay+1);
      cursor=bay+1;
    }
    groundPanel(cursor,bays);
  }
  if((edge.shopCorner?.trimOnly||canDetail&&corner&&groundWindows)){
    const head=facadeWindowBand(groundStorey,{...windowStyle,tall:false,roomHeight,use:'retail',shop:true})?.top;
    if(head!==undefined)shopCornerBands(data,building,edge,groundLayout,palette,groundFloorTop,head);
  }
  const first=Math.max(1,detailRows);
  panel(floorY(first),top,rows-first,upperLayout,0,upperBays,first);
  // Shallow iron guards sit on the string course. Never compete with
  // an existing balcony or add a walkable ledge outside the footprint.
  if(palette.haussmann&&upperWindows&&canDetail&&!edge.timber&&(edge.isEntrance||edge.shopFront)&&
     !edge.streetModules&&edge.length>=4&&edge.length<=20){
    for(const row of [2,rows-1]){
      if(balconies?.has(row)||data.parisianBands>=6)continue;
      const y=floorY(row), end=edge.length-.17;
      facadeBlock(data,edge,0,edge.length,y-.105,y+.015,.175,palette.trim,FINISH.stoneTrim);
      facadeBlock(data,edge,0,edge.length,y-.17,y-.105,.085,palette.cornice,FINISH.stoneTrim);
      balconyRail(data,wallPoint(edge,.17,y,.13),wallPoint(edge,end,y,.13),
        y,y+.98,fadedColor(0x282f32),true);
      data.parisianBands++;
    }
  }
  if(palette.manhattan&&!palette.flatiron&&data.coolers<8&&edge.exterior&&!edge.partyWall&&
      !raised&&upperWindows&&upperWindows.bottom>.52&&!rhythm&&!parity&&upperBays>=2&&
      !balconies?.size&&rows>2&&building.wallMaterial!=='glass'&&building.wallMaterial!=='brick'){
    const seed=palette.seed+edge.index*113;
    for(let bay=0;bay<upperBays&&data.coolers<8;bay++){
      if((bay+seed)%4!==0)continue;
      const x=(bay+.5)*upperBayWidth;
      const y=floorY(1+(seed+bay)%Math.min(4,rows-1))+upperWindows.bottom-.50;
      facadeBlock(data,edge,x-.39,x+.39,y,y+.36,.39,fadedColor(0x9c9b8c),FINISH.aluminium);
      wall(data,edge,x-.31,x+.31,y+.052,y+.307,fadedColor(0x4c5353),.395,FINISH.shutter);
      // Conduit anchored between the side of the unit and a wall box.
      if(x+.68<edge.length){
        const conduit=fadedColor(0x474440);
        const wire=(t,r)=>wallPoint(edge,x+.38+.25*t,y+.17-.12*Math.sin(Math.PI*t)+r,.028);
        for(let i=0;i<5;i++){
          const a=i/5,b=(i+1)/5;
          data.polygon([wire(a,-.009),wire(a,.009),wire(b,.009),wire(b,-.009)],conduit,FINISH.metal);
        }
        facadeBlock(data,edge,x+.59,x+.67,y+.12,y+.23,.045,conduit,FINISH.metal);
      }
      data.coolers++;
    }
  }
  if(edge.exterior&&palette.tower&&!balconies?.size&&towerRelief(data,edge,palette,floorY,upperLayout)){
    return detailRows ? bays+(detailRows-1)*upperBays : partialBays;
  }
  const streetStone=edge.streetModules?.stone??palette.streetStone;
  if (edge.streetRelief && rows>1) {
    facadeBlock(data,edge,0,edge.length,groundFloorTop-.148,groundFloorTop-.041,.071,streetStone,FINISH.stoneTrim);
    facadeBlock(data,edge,0,edge.length,groundFloorTop-.041,groundFloorTop,.125,streetStone,FINISH.stoneTrim);
  } else if (!raised && rows > 1 && profile !== 'modern' && !palette.urbanModules) {
    cornice(data,edge,groundFloorTop-Math.min(.10,groundStorey*.06),groundFloorTop,palette.trim,.028);
  }
  const bandHeight = Math.min(0.15, groundStorey * 0.11);
  if (palette.urbanModules) {
    if (building.roofStyle !== 'terrace' || !building.roofHeight) urbanCornice(data, edge, top, bandHeight, palette);
  } else if(edge.streetRelief){
    facadeBlock(data,edge,0,edge.length,top-.181,top-.081,.087,streetStone,FINISH.stoneTrim);
    facadeBlock(data,edge,0,edge.length,top-.081,top,.157,streetStone,FINISH.stoneTrim);
  } else if(palette.masonryShop&&edge.exterior){
    facadeBlock(data,edge,0,edge.length,top-bandHeight,top,.09,palette.shopJoinery,FINISH.metal);
  } else {
    cornice(data,edge,top-bandHeight,top,palette.cornice,.046);
  }
  return detailRows ? bays+(detailRows-1)*upperBays : partialBays;
}

function elevated(point, y) { return [point[0], y, point[2]]; }
function mixPoint(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function dormer(data, eave, ridge, palette) {
  const [a,b]=eave;
  const length=Math.hypot(b[0]-a[0],b[2]-a[2]);
  const dx=(b[0]-a[0])/length,dz=(b[2]-a[2])/length;
  const along=.38+((palette.seed>>>8)%23)*.01;
  const low=mixPoint(a,b,along),high=mixPoint(...ridge,along);
  const front=mixPoint(low,high,.38);
  const width=1.05;
  const edge={a:[front[0]-dx*width*.5,front[1],front[2]-dz*width*.5],dx,dz};
  const bottom=front[1]-.12, head=front[1]+.66;
  // Both cheeks meet the actual pitch. The apex runs farther up the slope
  // than the side rafters, so the two little valleys end in the main roof.
  const run=((high[2]-low[2])*dx-(high[0]-low[0])*dz)/(high[1]-low[1]);
  const depth=run*.66;
  const frontLeft=wallPoint(edge,0,head), frontRight=wallPoint(edge,width,head);
  const frontPeak=wallPoint(edge,width*.5,head+.30);
  const backLeft=wallPoint(edge,0,head-.028,-depth),backRight=wallPoint(edge,width,head-.028,-depth);
  const backPeak=wallPoint(edge,width*.5,frontPeak[1]-.028,-run*.96);
  for(const [from,to] of [[0,.22],[.83,width]])wall(data,edge,from,to,bottom,head,palette.trim,0,FINISH.plaster);
  wall(data,edge,.22,.83,bottom,bottom+.22,palette.trim,0,FINISH.plaster);
  wall(data,edge,.22,.83,head-.11,head,palette.trim,0,FINISH.plaster);
  wall(data,edge,.22,.83,bottom+.22,head-.11,palette.glass,-.026,FINISH.curtainedGlass);
  wall(data,edge,.51,.55,bottom+.22,head-.11,palette.frame,.012,FINISH.wood);
  const pane=[[.22,bottom+.22],[.22,head-.11],[.83,head-.11],[.83,bottom+.22]]
    .map(([along,y])=>wallPoint(edge,along,y,-.026));
  dormerTrim(data,[frontLeft,frontPeak,frontRight],pane,palette,FINISH.aluminium);
  data.polygon([frontLeft,frontPeak,frontRight],palette.trim,FINISH.plaster);
  data.polygon([wallPoint(edge,0,bottom),backLeft,frontLeft],palette.reveal,FINISH.plaster);
  data.polygon([wallPoint(edge,width,bottom),frontRight,backRight],palette.reveal,FINISH.plaster);
  data.top(frontLeft,frontPeak,backPeak,palette.roof,palette.roofFinish);
  data.top(frontLeft,backPeak,backLeft,palette.roof,palette.roofFinish);
  data.top(frontPeak,frontRight,backRight,palette.roofSide,palette.roofFinish);
  data.top(frontPeak,backRight,backPeak,palette.roofSide,palette.roofFinish);
}

function buildPitchedRoof(data, building, y, palette) {
  const { outer, holes, roofStyle, roofHeight } = building;
  if (holes.length || roofHeight < 0.12 || !['gable','hip','pyramid','mansard'].includes(roofStyle)) return false;
  const frame = pitchedRoofFrame(outer,building.roofOrientation,building.roofDirectionDegrees);
  if (!frame) return false;
  let [a,b,c,d] = frame.points.map(point => elevated(point,y));
  data.setRoofAxis(a,b);
  const centre = mixPoint(mixPoint(a,c,.5),mixPoint(b,d,.5),.5);
  const finish = palette.roofFinish;
  if (roofStyle === 'pyramid') {
    const peak = elevated(centre,y + roofHeight);
    for (const [p,q,tint] of [[a,b,palette.roof],[b,c,palette.roofSide],[c,d,palette.roofSide],[d,a,palette.roof]]) {
      data.top(p,q,peak,tint,finish);
    }
    return true;
  }
  if (roofStyle === 'mansard') {
    const eaves = [a,b,c,d];
    const shoulder = eaves.map(point => elevated(mixPoint(point,centre,.24),y + roofHeight * .78));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4, tint = i === 0 ? palette.roof : palette.roofSide;
      data.top(eaves[i],eaves[j],shoulder[j],tint,finish);
      data.top(eaves[i],shoulder[j],shoulder[i],tint,finish);
    }
    [a,b,c,d] = shoulder;
  }
  const p0 = elevated(mixPoint(a, d, 0.5), y + roofHeight);
  const q0 = elevated(mixPoint(b, c, 0.5), y + roofHeight);
  const inset = roofStyle === 'gable' ? 0 : Math.min(.34,frame.span / (2.4 * frame.ridgeLength));
  const p = mixPoint(p0, q0, inset), q = mixPoint(q0, p0, inset);
  data.top(a,b,q,palette.roof,finish);
  data.top(a,q,p,palette.roof,finish);
  data.top(c,d,p,palette.roofSide,finish);
  data.top(c,p,q,palette.roofSide,finish);
  pitchedRoofDetails(data,building,[a,b,c,d],p,q,palette,FINISH.aluminium);
  const hasDormer=palette.domestic&&building.sourceKey?.startsWith('zerana-synthetic-district/')&&
      roofStyle==='gable'&&frame.span>5.5&&frame.ridgeLength>5.8&&roofHeight>1.7&&palette.seed%3===0;
  if (hasDormer) {
    const from=outer[building.entryEdge],to=outer[(building.entryEdge+1)%outer.length];
    const face=mixPoint(from,to,.5),near=mixPoint(a,b,.5),far=mixPoint(c,d,.5);
    const distance=point=>Math.hypot(point[0]-face[0],point[2]-face[2]);
    if(distance(near)<=distance(far))dormer(data,[a,b],[p,q],palette);
    else dormer(data,[c,d],[q,p],palette);
  }
  if (['gable','hip'].includes(roofStyle) && palette.domestic && facadeStyle(building)===FACADE_STYLES.house &&
      frame.span>4 && frame.ridgeLength>5 && roofHeight>1 && palette.seed%3!==1) {
    // A chimney on the long roof slope, partially embedded under its flashing.
    const station=hasDormer ? .79 : .46;
    const eave=mixPoint(a,b,station), ridge=mixPoint(p,q,station);
    const centre=mixPoint(eave,ridge,.66);
    const stackTop=Math.min(y+roofHeight-.07,centre[1]+1.15);
    const stackBase=centre[1]-.32;
    const span=Math.hypot(b[0]-a[0],b[2]-a[2]);
    const axisX=(b[0]-a[0])/span,axisZ=(b[2]-a[2])/span;
    const stack=(width,depth,bottom,top,color,finish)=>{
      const ring=[[1,1],[-1,1],[-1,-1],[1,-1]].map(([sx,sz])=>
        [centre[0]+(sx*axisX*width-sz*axisZ*depth)/2,bottom,centre[2]+(sx*axisZ*width+sz*axisX*depth)/2]);
      const upper=ring.map(point=>elevated(point,top));
      for(let i=0;i<4;i++){
        const j=(i+1)%4;
        data.polygon([ring[i],upper[i],upper[j],ring[j]],color,finish);
      }
      data.top(upper[0],upper[1],upper[2],color,finish);
      data.top(upper[2],upper[3],upper[0],color,finish);
    };
    stack(.48,.36,stackBase,stackTop,palette.roofSide,FINISH.brick);
    stack(.56,.44,stackTop,stackTop+.07,palette.cornice,FINISH.concrete);
  }
  if (roofStyle !== 'gable') {
    data.top(b,c,q,palette.roofSide,finish);
    data.top(d,a,p,palette.roofSide,finish);
  } else {
    data.polygon([b, q, c], palette.wall, palette.wallFinish);
    data.polygon([d, p, a], palette.wall, palette.wallFinish);
  }
  return true;
}

function shedElevation(building, top, outer) {
  const [x,z] = roofDownhill(building.roofDirectionDegrees ?? 180);
  const project = point => point[0] * x + point[2] * z;
  const projections = outer.map(project);
  const high = Math.max(...projections);
  const span = Math.max(.001,high - Math.min(...projections));
  return point => top + building.roofHeight * (high - project(point)) / span;
}

function stationGlazing(data,face,palette) {
  data.polygon(face,palette.glass,FINISH.glass);
  const [a,b]=[face[0],face.at(-1)];
  const dx=b[0]-a[0], dz=b[2]-a[2], span=Math.hypot(dx,dz);
  if(span<.19)return;
  const roofAt=point=>Math.max(...face.filter(vertex=>vertex[0]===point[0]&&vertex[2]===point[2]).map(vertex=>vertex[1]));
  const topA=roofAt(a), topB=roofAt(b), base=a[1];
  const top=t=>topA+(topB-topA)*t;
  const at=(t,y)=>[a[0]+dx*t+.035*dz/span,y,a[2]+dz*t-.035*dx/span];
  const frame=fadedColor(0xa6aeae);
  const bar=(start,end,low,high)=>data.polygon([at(start,low(start)),at(start,high(start)),
    at(end,high(end)),at(end,low(end))],frame,FINISH.metal);
  const bays=Math.ceil(span/2.9);
  for(let i=0;i<bays;i++){
    const start=i/bays, end=Math.min(1,start+.075/span);
    if(Math.min(top(start),top(end))-base>.12)bar(start,end,()=>base,top);
  }
  for(let y=base+2.6;y<Math.max(topA,topB)-.09;y+=2.6){
    const start=topA>=y+.055 ? 0 : (y+.055-topA)/(topB-topA);
    const end=topB>=y+.055 ? 1 : (y+.055-topA)/(topB-topA);
    if(end-start>.004)bar(start,end,()=>y-.055,()=>y+.055);
  }
  if(Math.min(topA,topB)-base>.16)bar(0,1,t=>top(t)-.13,top);
}

function drawSemoyShopUpper(data,edge,low,top,palette,windows,axis,frame){
  edge.profiled=true;
  edge.trimLimit=Infinity;
  edge.fittedTrim=true;
  const a=frame.project(edge.a)[axis], b=frame.project(edge.b)[axis];
  const units=edge.length/Math.abs(b-a);
  const openings=windows.map(([station,width,sill,head,balcony])=>({
    middle:(station-a)/(b-a)*edge.length,width:width*units,sill:low+sill,head:low+head,balcony,
  })).sort((one,two)=>one.middle-two.middle);
  const stone=fadedColor(SURVEY_WINDOW_PROFILE.trim);
  const trim={...palette,frame:fadedColor(SURVEY_WINDOW_PROFILE.frame),glass:fadedColor(0x46606d)};
  const rail=fadedColor(0x677675);
  let cursor=0, count=0;
  data.setFacade(edge,low);
  for(const {middle,width,sill,head,balcony} of openings){
    const left=middle-width/2, right=middle+width/2;
    if(left<cursor+.03||right>edge.length-.03||head>top-.04)continue;
    wall(data,edge,cursor,left,low,top,palette.wall,0,palette.wallFinish);
    wall(data,edge,left,right,low,sill,palette.wall,0,palette.wallFinish);
    wall(data,edge,left,right,head,top,palette.wall,0,palette.wallFinish);
    opening(data,edge,left,right,sill,head,trim,balcony?'shop':'window',.55);
    fittedWindowTrim(data,edge,left,right,sill,head,top,stone,!!balcony);
    if(balcony){
      const [span,depth]=balcony, start=Math.max(.08,middle-span/2), end=Math.min(edge.length-.08,middle+span/2);
      facadeBlock(data,edge,start,end,low-.18,low+.02,depth,stone,FINISH.stoneTrim);
      const deck=low+.02;
      const guard=[[start,0],[start,depth-.04],[end,depth-.04],[end,0]]
        .map(([along,offset])=>wallPoint(edge,along,deck,offset));
      for(let i=1;i<guard.length;i++)balconyRail(data,guard[i-1],guard[i],deck,deck+1,rail,true);
      data.balconies++;
    }
    cursor=right;
    count++;
  }
  wall(data,edge,cursor,edge.length,low,top,palette.wall,0,palette.wallFinish);
  cornice(data,edge,top-.12,top,stone,.046);
  return count;
}

function buildRoof(data, building, top, palette, anchor, access) {
  const profiles=semoyShopRoof(building,top,anchor)??buildingRoofFaces(building,top);
  if(profiles){
    for(const survey of profiles){
      data.setRoofAxis([0,0,0],survey.axis);
      const deck=survey.flat&&building.roofMaterialAuthority!=='tagged';
      const color=deck?fadedColor(0x75716a):palette.roof, finish=deck?FINISH.gravel:palette.roofFinish;
      for(const panel of survey.surface)for(let i=1;i+1<panel.length;i++)
        data.top(panel[0],panel[i],panel[i+1],color,finish);
      for(const face of survey.walls){
        if(building.typology==='station'&&building.roofProfile&&building.wallMaterial==='glass')stationGlazing(data,face,palette);
        else data.polygon(face,palette.wall,palette.wallFinish);
      }
      for(const face of survey.clerestories)data.polygon(face,palette.glass,FINISH.glass);
      fittedRoofDetails(data,survey,building,top,palette,FINISH.aluminium);
      if(survey.towerOpenings.length){
        const shadow=fadedColor(0x221f1c);
        for(const face of survey.towerOpenings)data.polygon(face,shadow,FINISH.smooth);
      }
    }
    return;
  }
  if (buildPitchedRoof(data, building, top, palette)) return;
  const { outer, holes, roofStyle, roofHeight } = building;
  data.setRoofAxis(outer[0], outer[1]);
  // Use flat decks on complex outlines while preserving courtyards. A short
  // parapet on terrace roofs occupies only the allotted roof-height band.
  const rings = [outer, ...holes], positions = [], coordinates = [], holeIndices = [];
  const deck = roofStyle === 'shed' ? shedElevation(building,top,outer)
    : () => top + (roofStyle === 'terrace' ? 0 : roofHeight);
  for (const ring of rings) {
    if (positions.length) holeIndices.push(positions.length);
    for (const p of ring) {
      positions.push(elevated(p,deck(p)));
      coordinates.push(p[0], p[2]);
    }
  }
  if(access){
    const recorded=building.roofMaterialAuthority==='tagged';
    roomSurface(data,access.deck,0,access.deck.length,recorded?palette.roof:fadedColor(0x858480),
      recorded?palette.roofFinish:FINISH.gravel,true);
    const metal=fadedColor(0x465154),cap=fadedColor(0x829194);
    for(const edge of perimeterEdges(outer,true,-1)){
      const y=access.height,low=y+(roofStyle==='terrace'?roofHeight:0);
      const n=Math.max(1,Math.ceil(edge.length/1.45));
      for(const h of [.46,.91,1.49]){
        if(y+h<=low)continue;
        wall(data,edge,0,edge.length,y+h,y+h+.044,cap,-.02,FINISH.metal);
      }
      for(let i=0;i<n;i++){
        const s=i*edge.length/n;
        glazingBar(data,edge,s,Math.min(edge.length,s+.042),low,y+1.54,.002,-.046,metal,FINISH.metal,false);
      }
    }
  }else{
    const triangles = earcut(coordinates, holeIndices, 2);
    for (let i = 0; i < triangles.length; i += 3) {
      data.top(positions[triangles[i]], positions[triangles[i + 1]], positions[triangles[i + 2]], palette.roof, palette.roofFinish);
    }
  }
  if (!roofHeight) return;
  for (const [index, ring] of rings.entries()) {
    for (const edge of perimeterEdges(ring, index === 0, -1)) {
      if (roofStyle === 'shed') {
        const a = elevated(edge.a,top), b = elevated(edge.b,top), c = elevated(edge.a,deck(edge.a)), d = elevated(edge.b,deck(edge.b));
        data.polygon([a,c,d],palette.wall,palette.wallFinish);
        data.polygon([a,d,b],palette.wall,palette.wallFinish);
        continue;
      }
      const band = roofHeight;
      if (palette.urbanModules && roofStyle === 'terrace') {
        wall(data, edge, 0, edge.length, top, top+band, palette.urbanStone, 0, FINISH.concrete);
        urbanCornice(data, edge, top+band, Math.min(.15, band), palette);
      } else {
        wall(data, edge, 0, edge.length, top, top+band, palette.cornice);
      }
      if (roofStyle === 'terrace') {
        const low = top, high = low + band;
        const a = wallPoint(edge, 0, low, -0.15), b = wallPoint(edge, 0, high, -0.15);
        const c = wallPoint(edge, edge.length, high, -0.15), d = wallPoint(edge, edge.length, low, -0.15);
        data.polygon([d, c, b, a], palette.roofSide);
        data.top(wallPoint(edge, 0, high), wallPoint(edge, edge.length, high), c, palette.trim);
        data.top(wallPoint(edge, 0, high), c, b, palette.trim);
      }
    }
  }
}

/** Close the soffit of a surveyed upper volume and reuse those exact triangles
 * for the solid ceiling. Courtyards remain open. */
function buildSoffit(data, building, palette) {
  const points=[], coordinates=[], holes=[];
  for (const ring of [building.outer,...building.holes]) {
    if (points.length) holes.push(points.length);
    for (const [x,,z] of ring) {
      points.push([x,building.baseY,z]);
      coordinates.push(x,z);
    }
  }
  const triangles=earcut(coordinates,holes,2), solid=[];
  for (let i=0;i<triangles.length;i+=3) {
    const a=points[triangles[i]],b=points[triangles[i+1]],c=points[triangles[i+2]];
    const cross=(b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]);
    if (Math.abs(cross)<1e-10) continue;
    const face=cross>0?[a,c,b]:[a,b,c];
    data.polygon(face,palette.foundation,FINISH.concrete,true);
    solid.push(...face);
  }
  return solid;
}

function validBuilding(building) {
  if (!building) return false;
  const { outer, holes, baseY, height, floors, roofHeight } = building;
  const minHeight=building.minHeightMeters===undefined?1:BUILDING_LIMITS.minElevatedThicknessMeters;
  if (![baseY, height, roofHeight].every(Number.isFinite) || height < minHeight || roofHeight < 0 ||
      !Number.isInteger(floors) || floors<1 || floors>BUILDING_LIMITS.maxStoreys || !Array.isArray(outer) || !Array.isArray(holes)) return false;
  return [outer, ...holes].every(ring => Array.isArray(ring) && ring.length >= 3 &&
    ring.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) && Math.abs(area(ring)) > 0.15);
}

function gardenMasonry(data, walls, solids) {
  for (const {corners,height,seed} of walls) {
    const stone=fadedColor([0x8c8678,0x948a7b,0x8b897d][seed%3]);
    const coping=stone.clone().multiplyScalar(1.13);
    const centerX=(corners[0][0]+corners[2][0])*.5, centerZ=(corners[0][2]+corners[2][2])*.5;
    const bottom=corners.map(([x,y,z])=>[x,y-.08,z]);
    const shoulder=corners.map(([x,y,z])=>[x,y+height-.075,z]);
    const crown=corners.map(([x,y,z])=>[x+(centerX-x)*.06,y+height,z+(centerZ-z)*.15]);
    const face=(points,tint,horizontal=false)=>{
      data.polygon(points,tint,FINISH.stone,horizontal);
      solids.push(points[0],points[1],points[2],points[0],points[2],points[3]);
    };
    for(let i=0;i<4;i++){
      const next=(i+1)%4;
      face([bottom[i],shoulder[i],shoulder[next],bottom[next]],stone);
      face([shoulder[i],crown[i],crown[next],shoulder[next]],coping);
    }
    data.setRoofAxis(corners[0],corners[1]);
    face([...crown].reverse(),coping,true);
  }
}

export function prepareBuildingMeshes(packet, terrain, {showUses,useModules,interactiveDoors,shelterEnabled,deferInteriors}, street, findNeighbour) {
  const data = meshData();
  const {x,y,level}=terrain.id??{};
  const scale=2**level;
  const manhattan=!showUses&&Number.isFinite(scale)&&inManhattan((x+.5)/scale,(y+.5)/scale);
  data.towerBudget=1800;
  data.hallBudget=14;
  data.roofUnits=[];
  data.coolers=0;
  data.parisianBands=0;
  data.sillGuards=0;
  const streetFrontage=showUses ? undefined : jeanneDArcFrontage(terrain.anchor);
  if(streetFrontage)data.streetDisplayBudget=MAX_ADDED_STREET_DISPLAY_BAYS;
  data.terrain=terrain;
  data.entryGround=entranceGround(terrain,street,findNeighbour);
  // The footprint's vertex grades remain the fallback across a streaming edge.
  data.balconyGround=entranceGround(terrain);
  data.balconyStreet=street;
  if (interactiveDoors) {
    data.doors = [];
    data.shelterEnabled = shelterEnabled;
    data.deferInteriors=deferInteriors;
    data.stairs = [];
    data.stairBudget = BUILDING_LIMITS.maxStairCollisionTrianglesPerCell;
  }
  const buildings = packet.buildings.slice(0, BUILDING_LIMITS.maxBuildingsPerCell).filter(validBuilding);
  const groundBuildings=buildings.filter(building=>building.minHeightMeters===undefined).length;
  const canRecess=building=>building.minHeightMeters===undefined&&!building.windowlessShaft;
  const recessedPerBuilding=Math.floor(MAX_RECESSED_BAYS/Math.max(1,buildings.filter(canRecess).length));
  data.balconyProfile=balconyProfile(terrain);
  data.balconyDetailBuildings=new Set(buildings.filter(canPlanBalconies)
    .map(building=>building.id).sort().slice(0,MAX_BALCONY_DETAIL_BUILDINGS));
  data.balconyFamilies={};
  data.balconyPlans=[];
  data.recessedBays=0;
  data.publicEntranceStats=[];
  data.balconies=0;
  const lowRaisedBuildings=buildings.filter(building=>building.minHeightMeters!==undefined&&building.minHeightMeters<=SOFFIT_DETAIL_HEIGHT).length;
  const detailedBaysPerBuilding = Math.floor(MAX_DETAILED_BAYS / Math.max(1, groundBuildings));
  const lowRaisedBays = Math.floor(MAX_SOFFIT_LEVEL_BAYS / Math.max(1,lowRaisedBuildings));
  const renderedBuildings = [], gardenWalls = [], gardenSolids = [], soffits = new Map();
  let ringPoints = 0, detailedBays = 0;
  for (const building of buildings) {
    const points = building.outer.length + building.holes.reduce((sum, ring) => sum + ring.length, 0);
    if (ringPoints + points > BUILDING_LIMITS.maxCellPoints) continue;
    ringPoints += points;
    const raised=building.minHeightMeters!==undefined;
    const indicesBefore = data.indices.length;
    data.panes=data.doors?[]:undefined;
    data.paneBase=building.baseY;
    const approachStart=data.approaches.length;
    const top = building.baseY + building.height;
    const levels = facadeLevels(building,building.height,groundFloorUse(building));
    const stepped=building.storeyStep&&splitStoreyStep(building.outer,building.storeyStep);
    const lowerTop=stepped ? building.baseY+building.storeyStep.height : top;
    const lowerLevels=stepped ? {...levels,rows:1} : levels;
    const seed = buildingSeed(building.id);
    const style = facadeStyle(building);
    const housePlan=planHouseFacades(building);
    const composition = facadeComposition(building, style, seed, showUses);
    const highRise=isHighRise(building);
    const traditionalWindow=building.constructionYear===undefined
      ? building.profile==='loire'&&building.wallMaterial==='stone' : building.constructionYear<1948;
    const tower=manhattan&&highRise&&!raised&&!stepped&&levels.rows>=5&&building.roofStyle==='flat';
    const flatiron=tower&&isFlatiron(building.id)&&building.outer.length<=48&&levels.rows>=18&&levels.rows<=24;
    const haussmann=useModules&&!showUses&&!raised&&!stepped&&haussmannFacade(building,levels.rows,terrain.anchor?.geodetic);
    const dressingStone=haussmann&&building.wallMaterialAuthority!=='tagged';
    const wallTint = dressingStone ? [0xdacdb6,0xe5d6bd,0xdbcbb1][seed%3] : flatiron ? 0xead8b8 : showUses ? BUILDING_USE_COLORS[building.use ?? building.kind] : building.wallColor;
    const cutStone=building.neighborhood==='compact'&&building.profile==='masonry'&&building.wallMaterial==='stone'&&
      building.wallMaterialAuthority!=='tagged';
    const retail=!showUses&&!raised&&groundFloorUse(building)==='retail';
    const siteCategory=retail&&semoyStorefrontCategory(building.id);
    const frontage=retail ? storefrontKit(siteCategory)??shopArchitecture(building,seed) : undefined;
    const renderedMasonry=!showUses&&!raised&&!highRise&&building.wallMaterial==='plaster'&&
      (frontage||building.profile==='loire');
    const wallFinish = dressingStone ? FINISH.cutStone : renderedMasonry ? FINISH.limeRender : cutStone ? FINISH.cutStone : FINISH[building.wallMaterial] ??
      (building.profile === 'masonry' ? FINISH.stone : FINISH.plaster);
    const roofFinish = FINISH[building.roofMaterial] ??
      (['flat','terrace'].includes(building.roofStyle) ? FINISH.gravel : FINISH.tile);
    const shopColors=REGIONAL_SHOP_ACCENTS[building.profile]??SHOP_ACCENTS;
    const masonryShop=!showUses&&!raised&&levels.rows===1&&wallFinish===FINISH.brick&&groundFloorUse(building)==='retail';
    const palette = {
      seed, composition, levels, highRise, tower, flatiron, manhattan, baseY:building.baseY,
      hall:!showUses&&highHall(building),
      wall: fadedColor(wallTint), groundFloor: fadedColor(wallTint,composition?.heavyBase ? .76 : .83),
      wallFinish, roofFinish, groundFinish: wallFinish === FINISH.glass && !building.roofProfile ? FINISH.concrete : wallFinish,
      foundation: fadedColor(wallTint,0.52),
      trim: fadedColor(building.trimColor, 0.89), cornice: fadedColor(building.trimColor, 0.76),
      reveal: fadedColor(wallTint,0.66),
      frame: fadedColor(building.trimColor, building.profile === 'coastal' ? 0.7 : 0.54),
      door: fadedColor(['coastal','maghreb'].includes(building.profile) ? 0x336b6d : 0x5b4540),
      finishedDoor: fadedColor([0xf5f2ea,0xd1e8fa,0xe4d8c6,0xd9e6d3][(seed>>>10)%4]),
      glass: fadedColor(building.profile === 'makkah' ? 0x3e5d54 : building.profile === 'modern' ? 0x475d6a : 0x364d59),
      roof: fadedColor(building.roofColor), roofSide: fadedColor(building.roofColor, 0.87),
      accent: fadedColor(shopColors[seed % shopColors.length]),
      shop: frontage&&shopPalette(frontage),
      masonryShop, shopJoinery:fadedColor(masonryShop?shopColors[seed%shopColors.length]:0x39464a,.84),
      shutter: fadedColor(building.profile==='loire' ? [0x7e958d,0x758795,0x998578][seed%3] : 0x818780),
      domestic: !showUses && building.kind==='residential',
      streetStone:!showUses&&!raised&&!highRise&&!housePlan&&building.profile==='loire'&&building.neighborhood==='compact'&&
        ['stone','plaster','brick'].includes(building.wallMaterial) ? fadedColor(0xdbcab0,.92) : undefined,
      masonryTrim: !showUses && building.kind==='residential' && building.constructionYear<1948 &&
        ['stone','plaster','brick'].includes(building.wallMaterial) ? fadedColor(0xe4d9c2,.88):null,
      windowJoinery:{traditional:traditionalWindow,color:fadedColor(traditionalWindow
        ? [0xd6cdb9,0xc8d1c6,0xc4c3b9][seed%3] : [0xcdd1ca,0xd5d4cb,0x646862][seed%3])},
      storefrontSign:retail ? storefrontSlot(siteCategory?'fr':building.storefrontLocale,siteCategory||building.storefrontCategory) : undefined,
      swingShutters: !showUses && !manhattan && !highRise && building.kind==='residential' && (composition?.shutters ?? seed%3!==0) && !['modern','japanese','maghreb','makkah'].includes(building.profile)
        ? fadedColor([0x74867a,0x688090,0x80584c,0xb3ac97][(seed>>>4)%4]) : null,
    };
    if (useModules && usesUrbanModules(building)) Object.assign(palette, {
      urbanModules: true,
      aluminiumDark: fadedColor(0x3b454d), aluminiumLight: fadedColor(0x858582),
      urbanGlass: fadedColor(0x344958), urbanGlassLight: fadedColor(0x435965),
      urbanStone: fadedColor(0x7c6e61),
    });
    if(haussmann){
      Object.assign(palette,{haussmann,trim:fadedColor(0xece0ca),swingShutters:null,
        windowJoinery:{traditional:true,color:fadedColor(0xc9c1ac)}});
      data.architectureMaterials=true;
    }
    if(flatiron){
      const bronze=fadedColor(0x584439);
      Object.assign(palette,{wallFinish:FINISH.cutStone,groundFinish:FINISH.cutStone,
        composition:{...composition,rhythm:0},groundFloor:fadedColor(0xdac6a5),
        trim:fadedColor(0xffedcd),reveal:fadedColor(0x937861),frame:bronze,
        windowJoinery:{traditional:true,color:bronze},shopJoinery:bronze,
        shop:shopPalette({family:'aluminium',frame:0x493a30,fascia:0x655441,stone:0xcebc9c,
          detail:{depth:.26,stile:.089,kick:.22,transom:.53,mullion:.5,panel:0x514139,fillet:0xba9866}})});
      data.architectureMaterials=true;
    }
    const recessed=!showUses&&canRecess(building) ? {
      remaining:recessedPerBuilding,top:building.baseY+RECESSED_FACADE_HEIGHT,
      palette:{...palette,frame:palette.windowJoinery.color,
        glass:palette.glass.clone().lerp(fadedColor(0x8c9da6),.32)},
    } : undefined;
    const bayBudget=raised ? (building.minHeightMeters<=SOFFIT_DETAIL_HEIGHT?lowRaisedBays:0) : detailedBaysPerBuilding;
    let remainingBays = bayBudget;
    const facadeEdges = perimeterEdges(building.outer, true, building.entryBlocked?-1:building.entryEdge, building.entryFraction, building.shopFrontEdges);
    const front = facadeEdges.find(edge=>edge.isEntrance);
    // Glazing can wrap a compact freestanding shop, including the side
    // overlooking a plaza without a mapped road centreline.
    const wrapShop=retail&&building.typology==='shop'&&levels.rows===1&&building.height<=5.8&&
      !building.holes.length&&facadeEdges.length<=6&&facadeEdges.every(edge=>edge.length<=10);
    const partyWalls = new Set(building.partyWallEdges);
    const partyHeights = building.partyWallHeights ? new Map(building.partyWallHeights) : null;
    for(const edge of facadeEdges){
      const alignment=front ? edge.dx*front.dx+edge.dz*front.dz : 1;
      edge.face=edge.shopFront||edge.isEntrance||alignment>.72 ? 'front' : alignment<-.72 ? 'rear' : 'side';
      edge.partyWall=partyWalls.has(edge.index);
      if (edge.partyWall) edge.partyWallHeight=partyHeights?.get(edge.index);
      if(!showUses&&!raised&&!edge.partyWall&&front&&edge.face==='front'&&
        (building.kind==='residential'||building.kind==='commercial'||building.kind==='industrial')){
        const shop=(edge.isEntrance||edge.shopFront)&&groundFloorUse(building)==='retail';
        edge.conditionPhase=windowConditionPhase(seed,edge.index,shop||building.kind==='industrial');
      }
      if((flatiron||wrapShop&&!edge.partyWall)&&edge.length>3.1)edge.shopFront=true;
      if (raised) edge.isEntrance=edge.shopFront=false;
      if(!raised&&!edge.partyWall&&building.publicEntrances?.length){
        edge.publicEntrances=building.publicEntrances.filter(entrance=>entrance.edge===edge.index);
        if(edge.publicEntrances.length)edge.isEntrance=false;
      }
      if(!raised&&!edge.partyWall&&building.secondaryEntrance?.edge===edge.index){
        const {fraction}=building.secondaryEntrance;
        edge.secondaryAccess={...building.secondaryEntrance,fraction:edge.reverse?1-fraction:fraction};
      }
      if(!raised&&!edge.partyWall&&building.publicExit?.edge===edge.index){
        const {fraction}=building.publicExit;
        edge.secondaryAccess={...building.publicExit,id:'crossing',service:false,fraction:edge.reverse?1-fraction:fraction};
        edge.crossingDoor=true;
      }
      if(edge.isEntrance&&building.publicCrossing)edge.crossingDoor=true;
      if(!edge.partyWall&&building.garageAccess?.edge===edge.index){
        const {fraction}=building.garageAccess;
        edge.garageFraction=edge.reverse ? 1-fraction : fraction;
      }
    }
    const heritage=!showUses&&!housePlan&&orleansTimberFront(building,terrain.anchor,facadeEdges);
    if(heritage){
      facadeEdges.find(edge=>edge.index===heritage.index).timber=fadedColor(heritage.color);
      data.timberFronts=(data.timberFronts??0)+1;
    }
    if(!showUses&&!housePlan&&!raised&&!building.stationEntrances)orleansShopCorner(building,terrain.anchor,facadeEdges);
    if(flatiron){
      joinStoneCourses(facadeEdges);
      // The short chords at the three rounded corners cannot accommodate
      // full shop modules. Give them their own recessed low-level sash.
      for(const edge of facadeEdges)if(edge.length>=.65&&edge.length<=1.08&&!edge.partyWall)
        edge.narrowSash=true;
    }
    facadeEdges.sort((a, b) => Number(!!b.publicEntrances?.some(entry=>entry.primary))-Number(!!a.publicEntrances?.some(entry=>entry.primary)) ||
      Number(b.isEntrance) - Number(a.isEntrance) || Number(b.shopFront)-Number(a.shopFront) ||
      Number(b.secondaryAccess!==undefined)-Number(a.secondaryAccess!==undefined) ||
      Number(b.garageFraction!==undefined)-Number(a.garageFraction!==undefined) || b.length-a.length);
    const balconyContexts=showUses ? null : balconyFrontages(building,facadeEdges,data.balconyProfile);
    for (const edge of facadeEdges) {
      edge.lightSeed=seed;
      edge.lightBase=building.baseY;
      edge.profiled=!showUses&&!raised&&!highRise&&!edge.partyWall&&!edge.timber&&!edge.shopCorner&&
        edge.face==='front'&&edge.length>1.5&&(palette.domestic||retail||!!style.entrance);
      // On public buildings keep the entrance the most prominent feature.
      edge.trimLimit=style.entrance?style.entrance.depth-.008:Infinity;
      if(building.stationEntrances&&stationFacade(data,building,edge,lowerTop,palette))continue;
      if(building.stationEntrances)edge.isEntrance=false;
      if(!raised&&!highRise&&!building.windowlessShaft&&!edge.shopCorner&&streetFrontage?.(edge)){
        const category=retail&&(edge.isEntrance||edge.shopFront) ? building.storefrontCategory??'general' : undefined;
        const kit=streetFacadeKit(category,seed,frontage?.family==='shutter');
        edge.streetModules={stone:fadedColor(kit.stone),shop:kit.shop&&shopPalette(kit.shop)};
      }
      edge.streetRelief=!!edge.streetModules||!!palette.streetStone&&edge.exterior&&!edge.partyWall&&(edge.isEntrance||edge.shopFront)&&!edge.timber;
      if(!showUses&&!housePlan&&!raised&&!palette.urbanModules&&!haussmann)
        edge.order=limestoneOrder(building,edge,levels.rows,seed);
      data.architectureMaterials||=edge.streetRelief;
      const sideGarage=building.garageAccess&&building.garageAccess.edge!==building.entryEdge;
      const reserve = edge.isEntrance ? Math.min(Math.max(0,remainingBays-1),(building.shopFrontEdges?.length ?? 0)+Number(!!sideGarage)) : 0;
      const edgeBudget = flatiron ? remainingBays :
        Math.min(remainingBays-reserve, Math.ceil(bayBudget * (edge.isEntrance ? 0.65 : 0.35)));
      edge.drainage=drainStation(edge,building);
      if(!showUses&&!raised&&!edge.partyWall&&!flatiron&&edge.length>=4&&!edge.drainage&&
        (manhattan||building.storefrontLocale==='fr'||building.profile==='loire')&&
        (seed+edge.index*7)%4===1){
        edge.notice={y:building.baseY+1.12+(seed%7)*.043,index:(manhattan?0:4)+((seed>>>11)+edge.index)%4};
      }
      const elevation=edge.shopCorner ? {...palette,shop:shopPalette(edge.shopCorner),
        storefrontSign:storefrontSlot('fr',edge.shopCorner.category)} :
        edge.timber ? {...palette,wall:fadedColor(0xe5d2af),wallFinish:FINISH.limeRender} :
        edge.streetModules&&building.wallMaterialAuthority!=='tagged'&&['stone','plaster'].includes(building.wallMaterial)
          ? {...palette,wall:palette.wall.clone().lerp(edge.streetModules.stone,.24),wallFinish:FINISH.limeRender}
          : palette;
      const relief=edge.timber ? {remaining:30,top, palette:elevation} : recessed;
      const displaysBefore=data.shopDisplays??0;
      const used=housePlan?drawHouseWall(data,building,edge,lowerTop,elevation,housePlan,remainingBays):
        buildFacade(data, building, edge, lowerTop, elevation, style, edgeBudget, lowerLevels, relief, balconyContexts?.get(edge.index));
      if(edge.streetModules){
        data.modularStreetFaces??=[];
        data.modularStreetFaces.push({id:building.id,edge:edge.index,length:edge.length,
          family:edge.streetModules.shop?.family,displays:(data.shopDisplays??0)-displaysBefore});
      }
      if(wrapShop&&!edge.partyWall&&edge.length>2.2&&lowerTop-building.baseY>4.1){
        // A high parapet stays inside the measured height. Vents and a drip
        // edge break up the blank strip above the shopfront.
        const panel=fadedColor(0x424e53);
        const mid=edge.length*.5;
        facadeBlock(data,edge,0,edge.length,lowerTop-.22,lowerTop-.08,.103,panel,FINISH.aluminium);
        facadeBlock(data,edge,0,edge.length,lowerTop-.86,lowerTop-.82,.054,panel,FINISH.aluminium);
        for(const x of [mid-.48,mid+.48]){
          facadeBlock(data,edge,x-.39,x+.39,lowerTop-.71,lowerTop-.32,.042,panel,FINISH.aluminium);
          for(let j=0;j<4;j++){
            const y=lowerTop-.64+j*.077;
            wall(data,edge,x-.35,x+.35,y,y+.024,palette.trim,.05,FINISH.aluminium);
          }
        }
      }
      if(data.shelterEnabled&&!edge.partyWall&&edge.length>2.8&&!raised&&!showUses){
        const exposure=((seed+Math.imul(97,edge.index+1))>>>0)%17;
        // A sparse climbing vine on the blind return. Match ground height
        // along the actual edge and avoid the first window and the hinge.
        if(exposure<5&&!edge.isEntrance&&!edge.shopFront&&edge.length>4.5){
          const foot=edge.a[1]+(edge.b[1]-edge.a[1])*.24/edge.length;
          const height=Math.min(lowerTop-foot-.24,1.08+exposure*.41);
          const cluster=exposure%2?[0x444c29,0x596333,0x778049]:[0x393e22,0x49562c,0x6a6f36];
          for(let k=0;k<12&&height>.57;k++){
            const along=.23+.089*Math.sin(k*1.72+exposure),base=foot+height*k/12;
            const size=.14+.026*(k%4);
            const p=(u,v,o)=>wallPoint(edge,along+u,base+v,o);
            data.polygon([p(0,0,.023),p(-size*.59,.12,.059),p(.035,size+.112,.071),p(size*.65,.195,.054)],
              fadedColor(cluster[k%3]),FINISH.smooth);
          }
        }
      }
      zincDrainage(data,edge,building,lowerTop);
      remainingBays = Math.max(0,remainingBays-used);
      detailedBays += used;
    }
    for (const [holeIndex, hole] of building.holes.entries()) {
      for (const edge of perimeterEdges(hole, false, -1, undefined, undefined, holeIndex+1)) {
        if(!housePlan){buildFacade(data, building, edge, top, palette, style, 0, levels);continue;}
        const used=drawHouseWall(data,building,edge,top,palette,housePlan,remainingBays,holeIndex+1);
        remainingBays-=used;
        detailedBays+=used;
      }
    }
    if(stepped){
      const upperLevels={rows:levels.rows-1,first:levels.upper,upper:levels.upper,roomHeight:0};
      const upper={...building,outer:stepped.upper.ring,baseY:lowerTop,height:top-lowerTop,minHeightMeters:building.storeyStep.height};
      const podium={...building,outer:stepped.lower.ring};
      const terrace=!showUses&&canPlanBalconies(building)&&!building.holes.length ? {
        podium,terrace:perimeterEdges(podium.outer,true,-1).filter(edge=>{
          const source=stepped.lower.edges[edge.index];
          return source!==-1&&!partyWalls.has(source);
        }),
      } : undefined;
      const semoy=semoyShopPart(building.id);
      const semoyFrame=semoy&&semoyShopFrame(terrain.anchor);
      for(const edge of perimeterEdges(upper.outer,true,-1)){
        const source=facadeEdges.find(candidate=>candidate.index===stepped.upper.edges[edge.index]);
        edge.face=source?.face??'side';
        edge.partyWall=source?.partyWall??false;
        const windows=!edge.partyWall&&semoy?.windows[source?.index];
        const used=windows?
          drawSemoyShopUpper(data,edge,lowerTop,top,palette,windows,source.index===5?1:0,semoyFrame):
          buildFacade(data,upper,edge,top,palette,style,remainingBays,upperLevels,recessed,source?undefined:terrace);
        remainingBays=Math.max(0,remainingBays-used);
        detailedBays+=used;
      }
      data.setFacade();
      buildRoof(data,upper,top,palette,terrain.anchor);
      const lower=lowerStoreyRoof(building,stepped.lower.ring);
      buildRoof(data,lower,lowerTop,lower.roofStyle==='flat'
        ? {...palette,roof:fadedColor(0x75716a),roofFinish:FINISH.gravel} : palette);
    }else{
      data.setFacade();
      const access=data.doors?.find(p=>p.building===building&&p.roofAccess)?.roofAccess;
      buildRoof(data, building, top, palette,undefined,access);
      if(!access&&manhattan&&useModules)roofInstallations(data,building,palette,FINISH,fadedColor);
    }
    if (raised) soffits.set(building.id,buildSoffit(data,building,palette));
    if (!showUses && terrain.sourceId==='synthetic-district-v1' && data.approaches.length>approachStart) {
      const garden=districtGarden(terrain,building,data.approaches.slice(approachStart),seed);
      gardenMasonry(data,garden,gardenSolids);
      gardenWalls.push(...garden);
    }
    if(data.panes?.length){
      const owner=data.doors.find(plan=>plan.building===building&&plan.storeys>0);
      if(owner)owner.panes=data.panes.map(({suffix,...pane})=>({...pane,id:owner.id+suffix}))
        .filter(pane=>validDoorKey(pane.id));
    }
    if (data.indices.length > indicesBefore) {
      renderedBuildings.push(building);
      data.architectureMaterials||=renderedMasonry||!!frontage||!!heritage;
    }
  }
  if (!data.indices.length) return null;
  const {geometry,stairs,bytes}=modelGeometry(data);
  return { geometry, stairs, renderedBuildings, doors:data.doors ?? [], approaches:data.approaches,gardenWalls,gardenSolids,soffits,balconyPlans:data.balconyPlans,
    stats: { buildingCount: renderedBuildings.length, detailedBays, recessedBays:data.recessedBays, balconies:data.balconies, balconyFamilies:data.balconyFamilies,
      profileTriangles:Object.fromEntries(Object.entries(PROFILE_LIMITS).map(([key,limit])=>[key,limit-data.profiles[key]])),
      facadeModules: data.facadeModules,hasShutters:!!data.hasShutters,
      roofUnits:data.roofUnits,coolers:data.coolers,parisianBands:data.parisianBands,sillGuards:data.sillGuards,houseWindows:data.houseWindows??0,
      storefrontSigns:data.storefrontSigns??0,shopDisplays:data.shopDisplays??0,
      shopFrontages:data.shopFrontages,shopWindows:data.shopWindows??0,architectureMaterials:!!data.architectureMaterials,
      shopCornerFaces:data.shopCornerFaces,
      modularStreetFaces:data.modularStreetFaces,
      publicEntrances:data.publicEntranceStats,
      timberFronts:data.timberFronts??0,
      triangles: data.indices.length / 3 + (stairs?.attributes.position.count ?? 0) / 3, bytes } };
}

// Fixed point keeps metric UVs and ground offsets within 2 mm. Switch just
// the outlying attribute to floats for tall towers or very wide footprints.
const METRIC_SCALE = 256;
function metricPairs(values) {
  const packed = new Int16Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const value = Math.round(values[i] * METRIC_SCALE);
    if (value < -32768 || value > 32767) {
      const full = new Float32Array(values);
      for (let j = 0; j < full.length; j++) full[j] *= METRIC_SCALE;
      return new THREE.BufferAttribute(full, 2);
    }
    packed[i] = value;
  }
  return new THREE.BufferAttribute(packed, 2);
}

function modelGeometry(data) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  // Keep the full-detail facade in memory for the upcoming street as well.
  geometry.setAttribute('normal', new THREE.Int8BufferAttribute(data.normals, 3, true));
  geometry.setAttribute('color', new THREE.Uint8BufferAttribute(data.colors, 3, true));
  geometry.setAttribute('buildingMetricUv', metricPairs(data.metricUvs));
  geometry.setAttribute('buildingGrid', new THREE.Int16BufferAttribute(data.windowGrid, 3));
  geometry.setAttribute('buildingWindowBand', new THREE.Uint16BufferAttribute(data.windowBands, 2, true));
  geometry.setAttribute('buildingGroundHeights', metricPairs(data.groundHeights));
  geometry.setAttribute('buildingFinish', new THREE.Uint8BufferAttribute(data.finishes, 1));
  geometry.setIndex(data.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const stairs = stairGeometry(data.stairs);
  const vertexBytes = geo => Object.values(geo.attributes).reduce((sum, attr) => sum + attr.array.byteLength, 0);
  const bytes = geometry.index.array.byteLength + vertexBytes(geometry) + (stairs ? vertexBytes(stairs) : 0);
  return {geometry,stairs,bytes};
}

/** Stair joinery has no façade attributes or window shader. Keep its lighting normals and colours packed. */
function stairGeometry(groups) {
  if (!groups?.length) return null;
  const positions=[], normals=[], colors=[];
  const p=new THREE.Vector3(), q=new THREE.Vector3(), start=new THREE.Vector3();
  for (const [points,tint] of groups) {
    const rgb=[tint.r,tint.g,tint.b].map(channel=>Math.round(channel*255));
    for (let i=0;i<points.length;i+=3) {
      const a=points[i], b=points[i+1], c=points[i+2];
      start.fromArray(a);
      p.fromArray(b).sub(start);
      q.fromArray(c).sub(start);
      p.cross(q);
      if (p.lengthSq()<1e-16) continue;
      const normal=p.normalize().toArray().map(channel=>Math.round(channel*127));
      positions.push(...a,...b,...c);
      normals.push(...normal,...normal,...normal);
      colors.push(...rgb,...rgb,...rgb);
    }
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('normal',new THREE.Int8BufferAttribute(normals,3,true));
  geometry.setAttribute('color',new THREE.Uint8BufferAttribute(colors,3,true));
  geometry.computeBoundingSphere();
  return geometry;
}

function exportGeometry(geometry, buffers) {
  if (!geometry) return null;
  const attributes=Object.entries(geometry.attributes).map(([name,{array,itemSize,normalized}])=>{
    buffers.push(array.buffer);
    return [name,array,itemSize,normalized];
  });
  const index=geometry.index?.array;
  if(index)buffers.push(index.buffer);
  const {boundingBox:box,boundingSphere:sphere}=geometry;
  return {attributes,index,box:box&&[box.min.toArray(),box.max.toArray()],
    sphere:sphere&&[sphere.center.toArray(),sphere.radius]};
}

export function exportBuildingMeshes(result) {
  const buffers=[];
  if(!result)return {prepared:null,buffers};
  const {geometry,stairs,doors,renderedBuildings,...metadata}=result;
  const prepared={...metadata,renderedBuildings:renderedBuildings.map(building=>building.id),
    doors:doors.map(({building,...plan})=>({...plan,buildingId:building.id})),
    geometry:exportGeometry(geometry,buffers),stairs:exportGeometry(stairs,buffers)};
  return {prepared,buffers};
}

function adoptGeometry(packet) {
  if(!packet)return null;
  const geometry=new THREE.BufferGeometry();
  for(const [name,array,size,normalized] of packet.attributes)
    geometry.setAttribute(name,new THREE.BufferAttribute(array,size,normalized));
  if(packet.index)geometry.setIndex(new THREE.BufferAttribute(packet.index,1));
  const vector=elements=>new THREE.Vector3().fromArray(elements);
  if(packet.box)geometry.boundingBox=new THREE.Box3(vector(packet.box[0]),vector(packet.box[1]));
  if(packet.sphere)geometry.boundingSphere=new THREE.Sphere(vector(packet.sphere[0]),packet.sphere[1]);
  return geometry;
}

const WOOD_UNIFORMS='uniform sampler2D zeranaInteriorWood; uniform float zeranaInteriorWoodReady;';

function stairMaterial(wood) {
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.79,side:THREE.DoubleSide});
  if (!wood) return material;
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,wood);
    shader.vertexShader=`varying vec3 vStairPosition, vStairNormal;
      ${shader.vertexShader}`.replace('#include <begin_vertex>',`#include <begin_vertex>
        vStairPosition=position;
        vStairNormal=normal;
      `);
    shader.fragmentShader=`${WOOD_UNIFORMS}
      varying vec3 vStairPosition, vStairNormal;
      ${shader.fragmentShader}`.replace('#include <color_fragment>',`#include <color_fragment>
        if(zeranaInteriorWoodReady>.5) {
          vec3 weights=abs(vStairNormal);
          weights=weights*weights/max(dot(weights,weights),.001);
          vec3 p=vStairPosition*.74;
          vec3 wood=texture2D(zeranaInteriorWood,p.zy).rgb*weights.x
            +texture2D(zeranaInteriorWood,p.xz).rgb*weights.y
            +texture2D(zeranaInteriorWood,p.xy).rgb*weights.z;
          diffuseColor.rgb*=mix(vec3(1.),wood*2.15,.84);
        }
      `);
  };
  return material;
}

// Copy just the tracked vertices. Referencing the large geometry directly
// would make disposing a cancelled upload invalidate the street buffers.
function liveGlazing(source,panes,material){
  const geometry=new THREE.BufferGeometry();
  let bytes=0;
  for(const [name,attr] of Object.entries(source.attributes)){
    const n=attr.itemSize*4;
    const array=new attr.array.constructor(panes.length*n);
    panes.forEach(({vertex},i)=>{
      const start=vertex*attr.itemSize;
      array.set(attr.array.subarray(start,start+n),i*n);
    });
    geometry.setAttribute(name,new THREE.BufferAttribute(array,attr.itemSize,attr.normalized));
    bytes+=array.byteLength;
  }
  const index=new THREE.Uint16BufferAttribute(new Uint16Array(panes.length*6),1);
  geometry.setIndex(index);
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name='shelter-glazing';
  return {mesh,bytes:bytes+index.array.byteLength};
}

function liveGlassMaterial(base){
  const key=base.customProgramCacheKey(),compile=base.onBeforeCompile;
  const glass=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.82,transparent:true,depthWrite:false});
  glass.customProgramCacheKey=()=>key+'/live-glass';
  glass.onBeforeCompile=(shader,renderer)=>{
    compile(shader,renderer);
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      // The glass takes on the street reflection as the proxy recedes.
      float viewCos=clamp(dot(normal,normalize(vViewPosition)),0.,1.);
      float realPane=(1.-curtain)*(1.-boardCoverage)*smoothstep(.15,.72,viewCos);
      float through=(1.-smoothstep(1.48,4.14,viewDistance))*realPane;
      // Fade the false furniture into a street reflection before the
      // player's view of the real fittings becomes clear.
      vec3 coat=paneReflection(vec3(.085,.124,.145),vViewPosition,normal,paneUv,1.,vec2(.55,.38));
      outgoingLight=mix(outgoingLight,coat,(1.-smoothstep(2.94,4.14,viewDistance))*realPane);
      diffuseColor.a=1.-.81*through*(1.-fractureEdge);
      #include <opaque_fragment>`);
  };
  return glass;
}

function buildingMaterial(detailTexture, scans, sky, facadeAtlas, interiors, wood, houseGlazing, shopSigns, shopGlazing, circuit) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });

  // Reuse the terrain's tiny mipmapped detail texture. Metric UVs keep the
  // finish fixed on the mesh, including while the terrain anchor rebases.
  material.customProgramCacheKey = () => `zerana-building-finish-v31/${!!detailTexture}/${!!scans}/${!!sky}/${!!facadeAtlas}/${interiors}/${!!wood}/${houseGlazing}/${!!shopSigns}/${shopGlazing}`;
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <color_vertex>', /* glsl */`
      #include <color_vertex>
      vColor.rgb *= vColor.rgb;
    `);
    if (!detailTexture) return;
    if(scans)Object.assign(shader.uniforms,scans.uniforms);
    if(sky)Object.assign(shader.uniforms,sky.uniforms,{buildingCircuit:{value:circuit}});
    if (facadeAtlas) Object.assign(shader.uniforms, facadeAtlas);
    if (wood) Object.assign(shader.uniforms,wood);
    if (shopSigns) Object.assign(shader.uniforms,shopSigns);
    shader.uniforms.zeranaBuildingGrain = { value: detailTexture };
    shader.vertexShader = /* glsl */`
      attribute vec2 buildingMetricUv;
      attribute float buildingFinish;
      attribute vec3 buildingGrid;
      attribute vec2 buildingWindowBand;
      attribute vec2 buildingGroundHeights;
      varying vec2 vBuildingGroundHeights;
      varying vec2 vBuildingMetricUv;
      varying float vBuildingFinish;
      varying vec3 vBuildingGrid;
      varying vec2 vBuildingWindowBand;
      ${shader.vertexShader}
    `.replace('#include <begin_vertex>', /* glsl */`
      #include <begin_vertex>
      vBuildingMetricUv = buildingMetricUv / ${METRIC_SCALE}.;
      vBuildingFinish = buildingFinish;
      vBuildingGrid = buildingGrid / 256.;
      if (buildingGrid.z >= 0.) vBuildingGrid.y = buildingGrid.y / ${WINDOW_ROW_SCALE}.;
      vBuildingWindowBand = buildingWindowBand;
      vBuildingGroundHeights = buildingGroundHeights / ${METRIC_SCALE}.;
    `);
    shader.fragmentShader = /* glsl */`
      ${scans ? scanUniforms : ''}
      ${sky ? skySampling+paneReflectionFunctions+'\nuniform vec4 districtGrid; uniform int buildingCircuit;' : ''}
      ${wood ? WOOD_UNIFORMS : ''}
      ${houseGlazing ? houseWindowFunctions : ''}
      ${shopGlazing ? shopRoomFunctions : ''}
      ${facadeAtlas ? `
      uniform sampler2D zeranaFacadeAtlas;
      uniform float zeranaFacadeReady;
      vec4 sampleFacade(float slot, vec2 localUv) {
        vec2 gradientScale = vec2(247.0/768.0, 247.0/256.0);
        vec2 dx = dFdx(localUv)*gradientScale, dy = dFdy(localUv)*gradientScale;
        bool cornice = slot > 3.5;
        if(cornice) localUv.x = fract(localUv.x);
        vec2 uv = mix(vec2(4.5/256.), vec2(251.5/256.), clamp(localUv, 0., 1.));
        return textureGrad(zeranaFacadeAtlas, vec2((uv.x + min(slot,3.) - 1.)/3., uv.y), dx, dy);
      }
      ` : ''}
      uniform sampler2D zeranaBuildingGrain;
      ${windowRevealFunctions}
      ${sky ? apartmentRoomFunctions : ''}
      ${windowConditionFunctions}
      ${shopSigns ? storefrontSignFunctions : ''}
      varying vec2 vBuildingMetricUv;
      varying float vBuildingFinish;
      varying vec3 vBuildingGrid;
      varying vec2 vBuildingWindowBand;
      varying vec2 vBuildingGroundHeights;
      ${shader.fragmentShader}
    `.replace('#include <color_fragment>', /* glsl */`
      #include <color_fragment>
      float finish = floor(vBuildingFinish + 0.5);
      bool cutStone = finish==${FINISH.cutStone}.;
      bool limeRender = finish==${FINISH.limeRender}.;
      bool stoneTrim = finish==${FINISH.stoneTrim}.;
      bool shopTimber = finish==${FINISH.shopTimber}.;
      vec2 meters = vBuildingMetricUv;
      vec2 pixelWidth = max(fwidth(meters), vec2(.001));
      float viewDistance=length(vViewPosition);
      float closeDetail = 1.0 - smoothstep(18.0, 75.0, viewDistance);
      float encodedSlot=vBuildingGrid.z<0.?floor(-256.*vBuildingGrid.z+.5)/256.:0.;
      float facadeSlot=encodedSlot<${STOREFRONT_SLOT}.?floor(mod(encodedSlot,${DAMAGE_SLOT_STRIDE}.)):0.;
      ${interiors ? `
      bool interiorWall = !gl_FrontFacing && vBuildingGroundHeights.y<99. && vBuildingGroundHeights.y>.015 &&
        (finish==0. || finish==1. || finish==2. || finish==6. || finish==10. || cutStone || limeRender);
      if(interiorWall){
        float wood = 1.-smoothstep(.085,.104,vBuildingGroundHeights.y);
        vec2 condition=texture2D(zeranaBuildingGrain,meters*.37).rb;
        vec3 plaster=mix(vec3(.46,.416,.355),vec3(.56,.51,.445),smoothstep(.19,.71,condition.x));
        diffuseColor.rgb=mix(plaster,vec3(.135,.082,.043)*(.82+.28*condition.y),wood);
        finish=wood>.52 ? ${FINISH.wood}. : ${FINISH.plaster}.;
        cutStone=false;
        limeRender=false;
      }` : 'bool interiorWall=false;'}
      float plinth = 1.0 - smoothstep(.15,.37,vBuildingGroundHeights.y);
      float masonryBase = float(finish==0. || finish==1. || finish==2. || finish==6. || finish==10. || cutStone || limeRender);
      plinth *= interiorWall ? 0. : masonryBase;
      float contact = 1.0 - smoothstep(.015,.72,interiorWall ? vBuildingGroundHeights.y : vBuildingGroundHeights.x);
      diffuseColor.rgb *= mix(vec3(1.),vec3(.87,.83,.76),plinth);
      ${scans ? facadeWeathering : 'float facadeDamp=0., plasterLoss=0.;'}
      ${scans ? `
      float scanLayer=-1., period=1.;
      if (finish==1. || cutStone || limeRender) scanLayer=${SCAN.plaster}.;
      if (finish==2.) {scanLayer=${SCAN.stone}.; period=2.;}
      if (finish==3.) {scanLayer=${SCAN.tile}.; period=2.;}
      if (finish==4.) {scanLayer=${SCAN.gravel}.; period=2.;}
      if (finish==6.) scanLayer=${SCAN.brick}.;
      if (finish==9.) {scanLayer=${SCAN.slate}.; period=3.;}
      if (finish==10.) {scanLayer=${SCAN.concrete}.; period=2.;}
      if(stoneTrim){scanLayer=architectureScansReady>.5?${SCAN.ashlar}.:${SCAN.stone}.; period=2.3;}
      if(shopTimber&&architectureScansReady>.5){scanLayer=${SCAN.shutterWood}.; period=1.36;}
      if(limeRender&&gl_FrontFacing){
        float baseHeight=.36+.14*smoothstep(.35,.68,wallExposure.r);
        float base=1.-smoothstep(baseHeight-.035,baseHeight+.024,max(vBuildingGroundHeights.x,vBuildingGroundHeights.y));
        diffuseColor.rgb*=mix(vec3(1.),vec3(.69,.66,.58),.68*base);
        if(architectureScansReady>.5&&base>.55){scanLayer=${SCAN.plasteredStone}.; period=1.65;}
      }
      vec2 scanUv=meters/period;
      ${interiors ? sampleScan.replace('if(scanWeight>0.){','scanWeight*=interiorWall ? .42 : 1.;\n  if(scanWeight>0.){') : sampleScan}` : ''}
      float materialRoughness = roughness;
      float faceHeight=0., solidCoverage=1., surfaceRoughnessDelta=0.;
      ${houseGlazing ? houseWindowSurface : 'bool houseWindow=false; float curtain=0.;'}
      bool shopGlass = ${shopGlazing ? `finish==${FINISH.shopTimberGlass}.||finish==${FINISH.shopMetalGlass}.` : 'false'};
      bool modeledRoom=finish==5.&&vBuildingGrid.z<0.&&vBuildingWindowBand.y>0.&&vBuildingWindowBand.y<.999;
      bool occupiedPane=(houseWindow||finish==5.)&&vBuildingGrid.z<0.&&vBuildingWindowBand.y>.9999;
      float roomSeed=modeledRoom?vBuildingWindowBand.x:0.;
      float roomAspect=modeledRoom?4.*vBuildingWindowBand.y:1.;
      float roomVisibility=float(modeledRoom);
      float signEmission=0.;
      vec2 paneUv=vBuildingGrid.z<0. ? vBuildingGrid.xy : vec2(.5);
      float glazing = (houseWindow || shopGlass || finish == 5.0 || finish == 12.0) ? 1. : 0.;
      if (glazing>.0) {
        solidCoverage=0.;
        materialRoughness = .27;
        if(houseWindow)materialRoughness=mix(.22,.91,curtain);
        if(finish==12.)diffuseColor.rgb*=.81+.19*cos(meters.x*75.)*(1.-smoothstep(.015,.075,pixelWidth.x));
      } else if (finish == 13.0) {
        materialRoughness = 0.4;
      } else if (finish > .5 && closeDetail > .001) {
        vec2 grain = texture2D(zeranaBuildingGrain, meters * vec2(.54, .41)).rg - .5;
        float contrast = .22 * grain.r + .13 * grain.g;
        if(finish==1. || limeRender || finish==10. || stoneTrim){
          float aggregate=(limeRender ? .0024 : .0034)*grain.g;
          faceHeight=.003*grain.r+aggregate-.0035*plasterLoss;
          surfaceRoughnessDelta=.09*grain.g+.08*grain.r;
        }
        if (finish == 2.0 || finish == 6.0 || cutStone) {
          vec2 moduleSize = cutStone ? vec2(.78,.385) : (finish == 2.0 ? vec2(.64, .29) : vec2(.235, .078));
          vec2 course = meters / moduleSize;
          course.x += .5 * mod(floor(course.y), 2.0);
          vec2 gap = abs(fract(course + .5) - .5);
          vec2 aa = clamp(pixelWidth / moduleSize, vec2(.004), vec2(.12));
          vec2 joint = cutStone ? vec2(.009,.014) : vec2(.018,.028);
          float mortar = (1.0 - min(smoothstep(joint.x, joint.x + aa.x, gap.x),
            smoothstep(joint.y, joint.y + aa.y, gap.y))) * (1.0 - smoothstep(.2, .65, max(aa.x, aa.y) / .16));
          // The plaster scan on dressed limestone has no joint relief. For
          // brick and rubble, fade out synthetic joints once scans are ready.
          float synthetic=${scans ? 'cutStone ? 1. : 1.-scanWeight' : '1.'};
          float bevel=1.-smoothstep(.004,.023,min(gap.x*moduleSize.x,gap.y*moduleSize.y));
          float resolved=1.-smoothstep(.011,.045,max(pixelWidth.x,pixelWidth.y));
          faceHeight=.0038*grain.g-.0055*bevel*resolved*synthetic;
          surfaceRoughnessDelta=.10*grain.g+.09*mortar*synthetic;
          if(cutStone){
            vec2 block=fract(floor(course)*vec2(.173,.291));
            float hue=fract(dot(block,block.yx+1.83))-.5;
            diffuseColor.rgb*=1.+closeDetail*(vec3(.11,.092,.063)*hue-.18*mortar);
          }
          else contrast-=.17*mortar;
          materialRoughness = .89 + .08 * grain.g;
        } else if (finish == 3.0 || finish == 9.0) {
          float pitch = finish == 3.0 ? .26 : .19;
          float row = abs(fract(meters.y / pitch + .5) - .5);
          float line = 1.0 - smoothstep(.029, .029 + min(.15, pixelWidth.y / pitch), row);
          contrast -= .17 * line * (1.0 - smoothstep(.11, .54, pixelWidth.y / pitch));
          materialRoughness = .83 + .14 * grain.g;
        } else if (finish == 14.0) {
          ${wood ? `
          if(zeranaInteriorWoodReady>.5){
            vec3 planks=texture2D(zeranaInteriorWood,meters*vec2(.52,.81)).rgb;
            diffuseColor.rgb*=mix(vec3(1.),planks*2.18,.88*closeDetail);
            materialRoughness=.72+.10*grain.r;
          } else
          ` : ''}
          {
            vec2 board = meters / vec2(.18, 1.65);
            board.y += .5 * mod(floor(board.x), 2.);
            vec2 gap = abs(fract(board + .5) - .5);
            contrast += .15 * (fract(sin(dot(floor(board + .5), vec2(17.7, 9.3))) * 127.1) - .5);
            contrast -= .25 * (1. - smoothstep(.015,.056,min(gap.x,gap.y)));
            materialRoughness = .73;
          }
        } else if (finish==${FINISH.paintedBoards}. || finish==${FINISH.paintedRails}.) {
          bool vertical=finish==${FINISH.paintedBoards}.;
          ${wood ? `
          if(zeranaInteriorWoodReady>.5){
            vec2 grainUv=vertical?vec2(meters.y*.86,meters.x*.62):vec2(meters.x*.86,meters.y*.62);
            vec3 planks=texture2D(zeranaInteriorWood,grainUv).rgb;
            // Share the scanned planks with the floors while retaining the
            // shutter paint and giving its rails a different grain direction.
            float value=dot(planks,vec3(.2126,.7152,.0722));
            contrast+=(clamp(value*3.1,.48,1.42)-1.)*.74;
          }` : ''}
          float seam=abs(fract(meters.x/.158+.5)-.5);
          float edge=1.-smoothstep(.021,.021+clamp(pixelWidth.x/.158,.003,.18),seam);
          if(vertical)contrast-=.31*edge*(1.-smoothstep(.04,.115,pixelWidth.x))${wood ? '*(1.-zeranaInteriorWoodReady)' : ''};
          materialRoughness=.86+.11*grain.r;
        } else if (finish == 7.0 || finish == 8.0 || finish == 11.0) {
          bool rollup = finish == 11.0;
          float pitch = rollup ? .095 : (finish == 7.0 ? .18 : .38);
          float seam = abs(fract((rollup ? meters.y : meters.x) / pitch + .5) - .5);
          float aa = (rollup ? pixelWidth.y : pixelWidth.x) / pitch;
          float line = 1.0 - smoothstep(.024, .024 + min(.15, aa), seam);
          contrast -= .24 * line * (1.0 - smoothstep(.09, .44, aa));
          faceHeight=-.0038*(1.-smoothstep(.015,.16,seam))*(1.-smoothstep(.06,.32,aa));
          materialRoughness = finish == 7.0 ? .80 : .52;
        } else if(shopTimber){
          float paint=smoothstep(.66,.83,.5+.5*grain.r+.5*grain.g);
          diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.23,.15,.087),.31*paint*closeDetail);
          faceHeight=.0012*grain.g-.0018*paint;
          surfaceRoughnessDelta=.15*paint;
          materialRoughness=.72+.24*grain.g;
        } else if(finish==${FINISH.awning}.){
          contrast+=.085*(grain.r-.5)+.055*cos(meters.x*26.);
          materialRoughness=.92;
        } else if (finish == 4.0 || finish == 10.0) {
          contrast += .16 * grain.g;
          materialRoughness = .90 + .08 * grain.g;
        }
        // Keep fine pores on scanned masonry without duplicating its joints.
        diffuseColor.rgb *= 1.0 + closeDetail * ${scans ? 'mix(contrast,.18*grain.g,scanWeight)' : 'contrast'};
      }
      vec2 gridFootprint=fwidth(vBuildingGrid.xy);
      vec2 gridAA=clamp(gridFootprint,vec2(.001),vec2(.25));
      float damage=encodedSlot>=${DAMAGE_SLOT_STRIDE}.&&encodedSlot<${STOREFRONT_SLOT}. ? encodedSlot-facadeSlot : 0.;
      float damageCoverage=glazing;
      vec2 damageUv=vBuildingGrid.xy, damageAA=gridAA;
      if(vBuildingGrid.z>0.){
        bool exposed=vBuildingGrid.z>=${DAMAGE_GRID_FLAG}.;
        float gridType=exposed?vBuildingGrid.z-${DAMAGE_GRID_FLAG}.:vBuildingGrid.z;
        float gridStyle = mod(gridType, ${WINDOW_PARITY_GRID_STRIDE}.);
        float profile = mod(gridStyle, ${WINDOW_RHYTHM_GRID_STRIDE}.);
        float rhythm = floor(gridStyle / ${WINDOW_RHYTHM_GRID_STRIDE}.);
        float windowParity = floor(gridType / ${WINDOW_PARITY_GRID_STRIDE}.);
        bool urban = profile > ${URBAN_WINDOW_GRID_OFFSET}.;
        float width = profile - (urban ? ${URBAN_WINDOW_GRID_OFFSET}. : 0.);
        float bay = floor(vBuildingGrid.x);
        float parity = 1. - 2.*mod(bay, 2.);
        float shift = rhythm < .5 ? 0. : rhythm < 1.5 ? .10*parity
          : rhythm < 2.5 ? -.08*parity : .08*(1.-mod(bay,3.));
        float bottom = vBuildingWindowBand.x, top = vBuildingWindowBand.y;
        float band=exposed?floor(bottom*65535.+.5):0.;
        if(exposed)bottom=floor(band/16.)/4095.;
        vec2 p=fract(vBuildingGrid.xy)-vec2(.5+shift,(top+bottom)*.5);
        vec2 halfWindow = vec2(width*.5,(top-bottom)*.5);
        float mask=windowOpeningMask(p,halfWindow,gridAA);
        bool windowPresent=windowParity<.5||abs(mod(bay,2.)-(windowParity-1.))<.5;
        if(!windowPresent)mask=0.;
        ${scans ? `
        if(windowPresent&&gl_FrontFacing&&masonryBase>0.&&closeDetail>.001&&vBuildingGroundHeights.x<99.&&p.y<-halfWindow.y){
          float dripX=abs(p.x-.60*parity*halfWindow.x);
          float taper=1.-smoothstep(.043,.16+.12*wallExposure.b,-p.y-halfWindow.y);
          float wet=(1.-smoothstep(.016,.043+gridAA.x,dripX))*taper*closeDetail*(.36+.56*wallExposure.r);
          diffuseColor.rgb*=mix(vec3(1.),vec3(.76,.71,.64),wet);
          facadeDamp=max(facadeDamp,wet);
        }` : ''}
        if(mask>.001){
          vec3 faceNormal=normalize(vNormal)*(gl_FrontFacing ? 1. : -1.);
          vec2 scale=clamp(gridFootprint/pixelWidth,vec2(.025),vec2(1.));
          float depth=urban ? .14 : .18;
          vec2 rear=p+windowRecessOffset(faceNormal,normalize(vViewPosition),scale,depth);
          float sash=windowOpeningMask(rear,halfWindow,gridAA);
          vec2 clear=max(vec2(.008),halfWindow-.063*scale);
          paneUv=rear/(2.*clear)+.5;
          float glass=windowOpeningMask(rear,clear,gridAA);
          glass*=smoothstep(.019*scale.x-gridAA.x,.019*scale.x+gridAA.x,abs(rear.x));
          float rail=abs(rear.y-.24*halfWindow.y);
          if(!urban)glass*=smoothstep(.015*scale.y-gridAA.y,.015*scale.y+gridAA.y,rail);
          float shade=smoothstep(0.,halfWindow.y*1.1,halfWindow.y-rear.y);
          vec3 pane=mix(vec3(.045,.065,.080),vec3(.18,.22,.24),shade);
          vec3 frame=urban ? vec3(.105,.119,.130) : vec3(.38,.36,.32);
          glazing=mask*glass;
          // Stable per bay and storey, including after a floating origin change.
          float key=bay*13.39+floor(vBuildingGrid.y)*51.43+floor(vBuildingGrid.y)*.37+floor(width*81.+.0001);
          roomSeed=fract(sin(key+floor(width*256.+.5)*.17)*4375.1);
          float blind=smoothstep(.72,.76,roomSeed)*(1.-smoothstep(.88,.9,roomSeed));
          float covered=blind*step(1.-fract(roomSeed*54.)*.72,paneUv.y)*closeDetail;
          pane=mix(pane,vec3(.39,.34,.28)*(.89+.11*cos(paneUv.y*66.)),covered);
          roomVisibility=1.-covered;
          roomAspect=clamp((clear.y*scale.x)/max(.0001,clear.x*scale.y),.33,3.8);
          solidCoverage=1.-mask;
          vec3 joinery=mix(frame,pane,glass);
          ${facadeAtlas ? `
          if (urban && zeranaFacadeReady > .5 && closeDetail > .001 && mask*sash > .001) {
            vec4 surface = sampleFacade(${ATLAS_SLOT.window}., rear / (2.*halfWindow) + .5);
            joinery = mix(joinery, surface.rgb, .55 * surface.a * closeDetail * (1.-.72*glass));
          }
          ` : ''}
          vec3 windowColor=mix(windowJambColor(diffuseColor.rgb,rear,halfWindow),joinery,sash);
          diffuseColor.rgb=mix(diffuseColor.rgb,windowColor,mask);
          materialRoughness=mix(materialRoughness,.29,mask*glass);
          if(exposed&&viewDistance<48.&&mask*glass>.002&&gl_FrontFacing){
            damage=zeranaWindowCondition(mod(band,16.),bay);
            damageCoverage=mask*glass;
            damageUv=rear/(2.*halfWindow)+.5;
            damageAA=gridAA/(2.*halfWindow);
          }
          ${scans ? 'scanWeight *= 1.-mask;' : ''}
        }
      }
      ${facadeAtlas ? `
      if (facadeSlot > .5 && facadeSlot < 4.5 && zeranaFacadeReady > .5 && closeDetail > .001) {
        vec4 surface = sampleFacade(facadeSlot, vBuildingGrid.xy);
        float coverage = .9 * surface.a * closeDetail;
        diffuseColor.rgb = mix(diffuseColor.rgb, surface.rgb, coverage);
        solidCoverage*=1.-coverage;
        ${scans ? 'scanWeight *= 1. - coverage;' : ''}
      }
      ` : ''}
      float fractureEdge=0., boardCoverage=0.;
      // Real panes are transferred to a single transparent batch per room
      // at commit. Until that moment keep the opaque proxy, including during
      // a cancelled approach. Retain the original back-facing cloth.
      if(occupiedPane&&gl_FrontFacing)discard;
      if(damage>0.&&damageCoverage>.002&&gl_FrontFacing&&viewDistance<48.){
        bool boarded=damage>=${DAMAGE_SLOT_STRIDE*3}.;
        float reach=1.-smoothstep(boarded?22.:13.,boarded?48.:34.,viewDistance);
        vec3 timber;
        vec2 wear=zeranaWindowDamage(damageUv,damageAA,damage,meters,pixelWidth,timber)*reach*damageCoverage;
        fractureEdge=wear.x*(1.-.55*curtain);
        if(boarded)boardCoverage=wear.y;
        if(boarded||!houseWindow)diffuseColor.rgb=mix(diffuseColor.rgb,boarded?timber:vec3(.034,.030,.025),wear.y*.96);
        glazing*=1.-wear.y;
        materialRoughness=mix(materialRoughness,.88,wear.y);
      }
      ${shopSigns ? `if(encodedSlot>=${STOREFRONT_SLOT}.&&gl_FrontFacing&&viewDistance<46.){
        if(encodedSlot==${NOTICE_SLOT}.){
          if(all(greaterThan(vBuildingGrid.xy,vec2(0.)))&&all(lessThan(vBuildingGrid.xy,vec2(1.)))){
            vec3 note=survivorNotice(diffuseColor.rgb,vBuildingGrid.xy,floor(vBuildingWindowBand.x*8.+.5),meters,gridAA);
            diffuseColor.rgb=mix(note,diffuseColor.rgb,smoothstep(8.,23.,viewDistance));
          }
        }else{
        float ink=zeranaStorefrontInk(encodedSlot,vBuildingGrid.xy,gridAA,meters)*(1.-smoothstep(24.,46.,viewDistance));
        vec3 lettering=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722))>.37?vec3(.062,.075,.069):vec3(.81,.76,.62);
        diffuseColor.rgb=mix(diffuseColor.rgb,lettering,ink);
        materialRoughness=mix(materialRoughness,.84,ink);
        signEmission=ink*step(.41,fract(encodedSlot*.317));
        }
      }` : ''}
    `).replace('#include <aomap_fragment>',`
      #include <aomap_fragment>
      reflectedLight.indirectDiffuse *= 1. - .47 * contact;
      reflectedLight.indirectSpecular *= 1. - .56 * contact;
      ${sky ? `if(gl_FrontFacing&&!interiorWall&&(limeRender||stoneTrim||shopTimber)){
        float bounce=(1.-districtSkyNight)*closeDetail*(1.-.61*contact);
        reflectedLight.indirectDiffuse+=diffuseColor.rgb*vec3(.19,.168,.135)*bounce;
      }` : ''}
    `).replace('#include <roughnessmap_fragment>', /* glsl */`
      #include <roughnessmap_fragment>
      roughnessFactor = ${scans ? 'mix(materialRoughness,max(.35,scanSurface.b),scanWeight)' : 'materialRoughness'};
      roughnessFactor = clamp(roughnessFactor+surfaceRoughnessDelta*solidCoverage*closeDetail,.17,1.);
      roughnessFactor = mix(roughnessFactor,min(roughnessFactor,.62),.55*facadeDamp);
      roughnessFactor = mix(roughnessFactor,max(roughnessFactor,.91),.68*plasterLoss);
    `);
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',`
      #include <normal_fragment_maps>
      ${scans ? scanNormal : 'vec3 qx=dFdx(-vViewPosition), qy=dFdy(-vViewPosition);'}
      ${facadeRelief}`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>', `
      ${shopGlazing ? `if(shopGlass&&gl_FrontFacing&&viewDistance<56.){
        vec3 room=shopDisplayRoom(vBuildingGrid.xy,normalize(vViewPosition),normal,finish==${FINISH.shopTimberGlass}.);
        ${sky ? 'room*=mix(1.,.26,districtSkyNight);' : ''}
        room+=glazing*min(reflectedLight.directSpecular+reflectedLight.indirectSpecular,vec3(.62));
        outgoingLight=mix(room,outgoingLight,max(boardCoverage,smoothstep(22.,56.,viewDistance)));
      }` : ''}
      ${sky ? `
      float lampMask=1.,roomMix=0.;
      vec3 nearRoom=vec3(0.);
      if(gl_FrontFacing&&glazing>.001&&viewDistance<51.&&(roomVisibility>0.||(houseWindow&&curtain<.99))){
        roomMix=1.-smoothstep(24.,51.,viewDistance);
        float seed=houseWindow?vBuildingWindowBand.x:roomSeed;
        float aa=clamp(max(gridFootprint.x,gridFootprint.y),.002,.08);
        nearRoom=apartmentBehindGlass(paneUv,normalize(vViewPosition),normal,seed,aa,
          houseWindow?1.22:roomAspect,lampMask);
        lampMask=mix(1.,lampMask,roomMix);
        if(!houseWindow){
          nearRoom*=mix(1.,.092,districtSkyNight);
          nearRoom+=min(reflectedLight.directSpecular+reflectedLight.indirectSpecular,vec3(.22));
          outgoingLight=mix(outgoingLight,nearRoom,.83*roomMix*glazing*roomVisibility);
        }
      }` : ''}
      ${houseGlazing ? `if(houseWindow&&gl_FrontFacing){
        vec3 room=houseRoomColor(vBuildingGrid.xy,normalize(vViewPosition),normal,facadeSlot);
        ${sky ? 'room=mix(room,nearRoom,roomMix);' : ''}
        ${sky ? houseWindowNight : ''}
        room+=glazing*min(reflectedLight.directSpecular+reflectedLight.indirectSpecular,vec3(.62));
        outgoingLight=mix(room,outgoingLight,max(curtain,boardCoverage));
      }` : ''}
      ${sky ? `if(glazing>.001 && districtSkyEnabled>.5 && gl_FrontFacing){
        float litSeed=houseWindow?vBuildingWindowBand.x:roomSeed;
        if(districtSkyNight>.26 && litSeed>.87 && boardCoverage<.2){
          float lit=smoothstep(.26,.86,districtSkyNight)*glazing*districtGrid[buildingCircuit];
          vec3 warmth=mix(vec3(.64,.352,.128),vec3(.42,.51,.56),step(.972,litSeed));
          outgoingLight+=lit*warmth*(.54+.32*fract(litSeed*51.))*lampMask*(1.-.84*curtain);
          if(viewDistance<41. && litSeed>.935){
            float time=mod(districtWeather.z+litSeed*787.,17.);
            vec2 q=paneUv-vec2(time*.67-.25,.53+.017*sin(time*14.));
            float head=length((q-vec2(0.,.11))*vec2(1.17,1.));
            float shape=min(head-.074,length((q+vec2(.01,.22))*vec2(1.,.34))-.143);
            outgoingLight*=1.-.84*lit*(1.-smoothstep(-.019,.025,shape));
          }
        }
        vec2 coating=houseWindow ? vec2(.21-.09*curtain,.59) : vec2(.245,.52);
        ${shopGlazing ? 'if(shopGlass)coating=shopGlassReflection();' : ''}
        outgoingLight=paneReflection(outgoingLight,vViewPosition,normal,paneUv,glazing,coating);
      }` : ''}
      ${sky ? `if(signEmission>.01){
        float pulse=mod(districtWeather.z+encodedSlot,12.);
        float power=pulse<.68?step(.08,sin(pulse*45.)):1.;
        outgoingLight+=vec3(.86,.61,.33)*signEmission*power*districtSkyNight*districtGrid[buildingCircuit];
      }` : ''}
      if(fractureEdge>.001){
        vec3 sharpEdge=max(outgoingLight*1.19,vec3(.36,.43,.42)${sky?'*mix(1.,.18,districtSkyNight)':''});
        outgoingLight=mix(outgoingLight,sharpEdge,fractureEdge*.68);
      }
      #include <opaque_fragment>`);
  };
  return material;
}

/** Batched opaque draws per visible cell. Meshes follow the terrain root's
 * rebase, admission and disposal. The building layer leaves physics unchanged. */
export class BuildingView {
  constructor(view, showUses, useModules, interactiveDoors = false) {
    const params = new URLSearchParams(globalThis.location?.search);
    this.view = view;
    this.showUses = showUses ?? (params.get('building-colors') === 'use');
    this.useModules = !this.showUses && (useModules ?? (params.get('facades') !== '0'));
    this.interactiveDoors = interactiveDoors;
    this.shopSigns = this.showUses ? undefined : { zeranaStorefrontSigns:{ value:null } };
  }

  loadFacadeAtlas() {
    if (!this.view.renderer || !this.view.surfaceDetail) return undefined;
    if (!this.facadeAtlas) {
      const uniforms = { zeranaFacadeAtlas: { value: null }, zeranaFacadeReady: { value: 0 } };
      this.facadeAtlas = uniforms;
      this.facadeAtlasLoading = new THREE.TextureLoader().loadAsync(new URL('../assets/streets/urban-facade.webp', import.meta.url).href).then(texture => {
        if (this.facadeAtlas !== uniforms) { texture.dispose(); return; }
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = Math.min(4, this.view.renderer.capabilities.getMaxAnisotropy());
        uniforms.zeranaFacadeAtlas.value = texture;
        uniforms.zeranaFacadeReady.value = 1;
        this.onFacadeAtlasReady?.();
      }, () => { /* The geometric details retain their procedural finish if the atlas is unavailable. */ });
    }
    return this.facadeAtlas;
  }

  loadInteriorWood() {
    if (!this.view.renderer || !this.view.surfaceDetail) return undefined;
    if (!this.interiorWood) {
      const uniforms={zeranaInteriorWood:{value:null},zeranaInteriorWoodReady:{value:0}};
      this.interiorWood=uniforms;
      const asset=new URL('../assets/streets/interior-wood.webp',import.meta.url).href;
      this.interiorWoodLoading=new THREE.TextureLoader().loadAsync(asset).then(texture=>{
        if(this.interiorWood!==uniforms){texture.dispose();return;}
        texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
        texture.colorSpace=THREE.SRGBColorSpace;
        texture.anisotropy=Math.min(8,this.view.renderer.capabilities.getMaxAnisotropy());
        this.view.renderer.initTexture(texture);
        uniforms.zeranaInteriorWood.value=texture;
        uniforms.zeranaInteriorWoodReady.value=1;
      },()=>{ /* Procedural floorboards remain available. */ });
    }
    return this.interiorWood;
  }

  async loadStorefrontAtlas(signal) {
    if(typeof Worker==='function'&&typeof OffscreenCanvas==='function'){
      const mask=await new Promise(resolve=>{
        let worker;
        try{worker=new Worker(new URL('./storefront-signs.worker.mjs',import.meta.url),{type:'module'});}
        catch{resolve(null);return;}
        const stop=()=>finish(null);
        const finish=value=>{
          clearTimeout(timeout);
          worker.terminate();
          signal.removeEventListener('abort',stop);
          resolve(value);
        };
        const timeout=setTimeout(stop,4000);
        signal.addEventListener('abort',stop,{once:true});
        worker.onmessage=({data})=>finish(data);
        worker.onerror=worker.onmessageerror=stop;
      });
      if(signal.aborted)return null;
      const texture=storefrontTexture(mask);
      if(texture)return texture;
    }
    return storefrontTexture(drawStorefrontMask(document.createElement('canvas')));
  }

  prepareMaterials() {
    if(this.useModules)this.loadFacadeAtlas();
    if(this.interactiveDoors&&!this.showUses)this.loadInteriorWood();
  }

  dispose() {
    this.facadeAtlas?.zeranaFacadeAtlas.value?.dispose();
    this.facadeAtlas = null;
    this.interiorWood?.zeranaInteriorWood.value?.dispose();
    this.interiorWood=null;
    for(const material of this.liveWarmup??[]){
      this.view.resources.delete(material);
      material.dispose();
    }
    this.liveWarmup=null;
    this.houseShadow?.dispose();
    this.houseShadow=null;
    this.storefrontAtlasController?.abort();
    this.shopSigns?.zeranaStorefrontSigns.value?.dispose();
    if(this.shopSigns)this.shopSigns.zeranaStorefrontSigns.value=null;
  }

  meshOptions() {
    const {showUses,useModules,interactiveDoors,shelterEnabled,deferInteriors}=this;
    return {showUses,useModules,interactiveDoors,shelterEnabled,deferInteriors};
  }

  stage(cell, packet, street, streetAt) {
    if (!packet?.buildings?.length) return null;
    if (!cell || packet.terrainSourceId !== cell.packet.sourceId) throw new Error('BUILDING_RENDER_SOURCE_MISMATCH');
    const findNeighbour=id=>{
      const neighbour=this.view.findCell?.(id);
      return neighbour&&{packet:neighbour.packet,street:streetAt?.(id)};
    };
    const result = prepareBuildingMeshes(packet,cell.packet,this.meshOptions(),street,findNeighbour);
    return this.mount(cell,packet,result);
  }

  stagePrepared(cell,packet,prepared) {
    if (!cell || packet.terrainSourceId !== cell.packet.sourceId) throw new Error('BUILDING_RENDER_SOURCE_MISMATCH');
    if(!prepared)return null;
    // Keep references to the original packet consistent with the local path.
    const buildings=new Map(packet.buildings.map(building=>[building.id,building]));
    const color=value=>value&&new THREE.Color().copy(value);
    const doors=prepared.doors.map(({buildingId,...plan})=>({...plan,building:buildings.get(buildingId),
      color:color(plan.color),glass:color(plan.glass),
      shelter:plan.shelter&&{...plan.shelter}}));
    return this.mount(cell,packet,{...prepared,doors,geometry:adoptGeometry(prepared.geometry),stairs:adoptGeometry(prepared.stairs),
      renderedBuildings:prepared.renderedBuildings.map(id=>buildings.get(id))});
  }

  mount(cell,packet,result) {
    if (!result) return null;
    const { geometry, stairs, renderedBuildings, doors, approaches, gardenWalls, gardenSolids, soffits, balconyPlans, stats } = result;
    for (const plan of doors) if (plan.shelter) {
      const {edge,left}=plan.shelterOpening;
      const {local,fits}=shelterPlacement(plan.building,{width:plan.width,floor:plan.floor,
        at:(x,y,z)=>wallPoint(edge,left+x,y,z),stairClearance:plan.shelter.stairClearance,inside:insideBuilding,lane:plan.parkingRamp?.lane});
      plan.shelter.canPlace=(position,halfWidth,halfDepth)=>fits(...local(position),halfWidth,halfDepth);
    }
    const atlas = stats.facadeModules ? this.loadFacadeAtlas() : undefined;
    const wood = !this.showUses&&(stats.hasShutters||doors.some(door=>door.storeys>0))?this.loadInteriorWood():undefined;
    if(stats.architectureMaterials)this.view.scans?.loadArchitecture?.();
    if(stats.storefrontSigns&&this.view.renderer&&this.shopSigns&&!this.storefrontAtlasLoading&&typeof document!=='undefined'){
      const controller=this.storefrontAtlasController=new AbortController();
      this.storefrontAtlasLoading=this.loadStorefrontAtlas(controller.signal).then(texture=>{
        if(controller.signal.aborted){texture?.dispose();return;}
        this.shopSigns.zeranaStorefrontSigns.value=texture;
      },()=>{ /* Storefronts keep their fascia if neither canvas can draw the lettering. */ });
    }
    const material = buildingMaterial(this.view.surfaceDetail,
      this.showUses ? null : this.view.scans, this.showUses ? null : this.view.daySky, atlas,!!doors.length,wood,!!stats.houseWindows,
      this.shopSigns,!!stats.shopWindows,circuitIndex(cell.packet.id));
    if (doors.length) material.side = THREE.DoubleSide;
    const stairFinish=stairs ? stairMaterial(wood) : null;
    // A single glass program across all street styles. It uses no stone,
    // wood, shop or lettering textures. Only the power circuit varies.
    const paneProgram=doors.some(p=>p.panes?.length)&&this.view.daySky&&this.view.surfaceDetail
      ? buildingMaterial(this.view.surfaceDetail,null,this.view.daySky,null,false,null,true,null,false,circuitIndex(cell.packet.id))
      : undefined;
    this.view.detailReveal?.apply(material);
    if(stairFinish)this.view.detailReveal?.apply(stairFinish);
    const resources=stairs ? [geometry,material,stairs,stairFinish] : [geometry,material];
    try {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'procedural-buildings';
      // Fill the depth buffer before foliage, street furniture and distant
      // facades. Real openings still pass fragments behind the wall.
      mesh.renderOrder = -1;
      mesh.visible = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if(stats.houseWindows)mesh.customDepthMaterial=this.houseShadow??=houseWindowShadow();
      let stairMesh;
      if (stairs) {
        stairMesh=new THREE.Mesh(stairs,stairFinish);
        stairMesh.name='building-stairs';
        stairMesh.castShadow=true;
        stairMesh.receiveShadow=true;
        mesh.add(stairMesh);
      }
      cell.root.add(mesh);
      for (const resource of resources) {
        this.view.own(resource);
        cell.resources.add(resource);
      }
      return { cell, packet, mesh, geometry, material, stairMesh, resources, renderedBuildings, doors, approaches,wood,
        gardenWalls,gardenSolids,soffits,balconyPlans,stats,paneProgram,interiors:new Set(),disposed:false };
    } catch (error) {
      for (const resource of resources) resource.dispose();
      throw error;
    }
  }

  async compile(handle, waitForAssets = false) {
    if (!handle) return;
    if (waitForAssets && handle.stats.facadeModules) await this.facadeAtlasLoading;
    if (waitForAssets && handle.wood) await this.interiorWoodLoading;
    if (handle.stats.storefrontSigns) await this.storefrontAtlasLoading;
    if(handle.disposed)return;
    const {renderer,camera,scene}=this.view;
    if(handle.paneProgram&&!this.liveWarmup){
      const glass=liveGlassMaterial(handle.paneProgram);
      const stair=stairMaterial(handle.wood);
      const materials=this.liveWarmup=[glass,stair];
      const preview=new THREE.Group();
      for(const material of materials){
        this.view.own(material);
        preview.add(new THREE.Mesh(handle.geometry,material));
      }
      // Compile with street lighting. Only the programs stay resident.
      glass.addEventListener('dispose',()=>{if(this.liveWarmup===materials)this.liveWarmup=null;});
      renderer.compileAsync(preview,camera,scene).then(()=>{
        if(this.liveWarmup!==materials)return;
        for(const material of materials)warmUniforms(renderer,material);
      }).catch(()=>{});
    }
    await renderer.compileAsync(handle.mesh,camera,scene);
  }

  stageInterior(handle,plan) {
    if(!plan?.room || !handle || handle.disposed || handle.interiors.has(plan.id))return null;
    const data=meshData();
    data.stairs=[];
    paintRoom(data,plan.room);
    const {geometry,stairs,bytes}=modelGeometry(data);
    const mesh=new THREE.Mesh(geometry,handle.material);
    mesh.name='building-interior';
    const resources=[geometry];
    let glazing;
    if(plan.panes?.length&&handle.paneProgram){
      const glass=liveGlassMaterial(handle.paneProgram);
      glazing=liveGlazing(handle.geometry,plan.panes,glass);
      mesh.add(glazing.mesh);
      resources.push(glass,glazing.mesh.geometry);
    }
    if(stairs){
      const finish=stairMaterial(handle.wood);
      const steps=new THREE.Mesh(stairs,finish);
      steps.name='building-stairs';
      steps.castShadow=steps.receiveShadow=true;
      resources.push(stairs,finish);
      mesh.add(steps);
    }
    mesh.castShadow=mesh.receiveShadow=true;
    for (const resource of resources) this.view.own(resource);
    return {handle,plan,mesh,resources,glazing,bytes:bytes+(glazing?.bytes??0),uploads:[mesh,...mesh.children.filter(child=>child.isMesh)]};
  }

  compileInterior({mesh}) {
    // An approach can be cancelled on the next frame, which releases its stair
    // material. Prepare the program without polling the disposable material.
    try { this.view.renderer?.compile(mesh,this.view.camera,this.view.scene); }
    catch { /* The actual draw can still build the program. */ }
  }

  commitInterior({handle,plan,mesh,resources,glazing}) {
    handle.mesh.add(mesh);
    for (const resource of resources) handle.cell.resources.add(resource);
    handle.resources.push(...resources);
    handle.interiors.add(plan.id);
    // Only the four vertices of a tracked, committed opening may reveal
    // this room. No changes to the index: breakage and repair still own it.
    if(!glazing)return;
    const band=handle.geometry.getAttribute('buildingWindowBand');
    const index=glazing.mesh.geometry.index;
    for(const [i,pane] of plan.panes.entries()){
      const {vertex}=pane;
      const j=4*i;
      if(handle.geometry.index.getX(pane.index+1)!==vertex)
        index.array.set([j,j+1,j+2,j,j+2,j+3],6*i);
      for(let i=vertex;i<vertex+4;i++)band.setY(i,1);
      band.addUpdateRange(vertex*2,8);
      band.needsUpdate=true;
    }
    index.needsUpdate=true;
    (handle.glassIndices??=new Map()).set(plan.id,index);
  }

  discardInterior({resources}) {
    for (const resource of resources) {
      resource.dispose();
      this.view.resources.delete(resource);
    }
  }

  warm(handle) {
    if (!handle) return;
    this.view.warmMeshes(handle.stairMesh ? [handle.mesh,handle.stairMesh] : [handle.mesh]);
  }

  commit(handle) {
    if (!handle) return;
    const { cell, mesh } = handle;
    if (handle.disposed || this.view.findCell(cell.packet.id) !== cell) throw new Error('BUILDING_STALE_RENDER_CELL');
    if (cell.buildingSurface !== handle) this.remove(cell.buildingSurface);
    cell.buildingSurface = handle;
    mesh.visible = true;
  }

  remove(handle) {
    if (!handle || handle.disposed) return;
    handle.disposed = true;
    handle.mesh.removeFromParent();
    for (const resource of handle.resources) {
      if (handle.cell.resources.has(resource) && this.view.resources.has(resource)) resource.dispose();
      handle.cell.resources.delete(resource);
      this.view.resources.delete(resource);
    }
    if (handle.cell.buildingSurface === handle) handle.cell.buildingSurface = null;
  }
}
