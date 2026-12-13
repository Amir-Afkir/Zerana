import * as THREE from 'three';
import { storefrontCategories, storefrontLocales } from '../../src/generation/buildings/model.ts';

export const STOREFRONT_SLOT = 64;
export const STOREFRONT_ASPECT = 5.3;
const CELL_WIDTH = 192, CELL_HEIGHT = 36, COLUMNS = 8;
const SIGN_ROWS = Math.ceil(storefrontCategories.length * storefrontLocales.length / COLUMNS);
const ROWS = SIGN_ROWS + 1;
export const NOTICE_SLOT = 127;
const notes=['NO WATER','DON’T RUN','GONE NORTH','MISSING','SANS EAU','PAS UN BRUIT','PARTIS AU NORD','DISPARU'];
const ATLAS_WIDTH=COLUMNS*CELL_WIDTH, ATLAS_HEIGHT=ROWS*CELL_HEIGHT;
const LETTERING = {
  fr:['BOUTIQUE','RESTAURANT','CAFÉ','BOULANGERIE','ÉPICERIE','PRÊT-À-PORTER','LIBRAIRIE','FLEURISTE','COIFFURE'],
  en:['SHOP','RESTAURANT','CAFÉ','BAKERY','GROCERY','CLOTHING','BOOKSHOP','FLORIST','HAIR SALON'],
  es:['TIENDA','RESTAURANTE','CAFETERÍA','PANADERÍA','ALIMENTACIÓN','MODA','LIBRERÍA','FLORISTERÍA','PELUQUERÍA'],
  ar:['متجر','مطعم','مقهى','مخبز','بقالة','ملابس','مكتبة','زهور','حلاقة'],
  ja:['商店','食堂','喫茶店','パン屋','食料品','洋品店','書店','花屋','理容室'],
  pt:['LOJA','RESTAURANTE','CAFÉ','PADARIA','MERCEARIA','VESTUÁRIO','LIVRARIA','FLORISTA','CABELEIREIRO'],
};

export function storefrontSlot(locale, category) {
  const language = Math.max(0, storefrontLocales.indexOf(locale));
  const activity = Math.max(0, storefrontCategories.indexOf(category));
  return STOREFRONT_SLOT + language * storefrontCategories.length + activity;
}

// Small, unbranded marks used on streets where the data cannot select a language.
const MARKS = [
  [[[0,0],[32,0],[36,9],[32,13],[27,10],[22,13],[17,10],[12,13],[7,10],[3,13],[0,9],[0,0]],[[6,14],[6,24],[30,24],[30,14]]],
  [[[8,1],[8,11],[11,14],[14,11],[14,1]],[[11,1],[11,24]],[[26,1],[22,6],[22,14],[27,14],[27,24],[27,1],[26,1]]],
  [[[5,6],[27,6],[27,17],[23,21],[9,21],[5,17],[5,6]],[[27,8],[33,8],[34,11],[32,15],[27,15]],[[1,24],[32,24]]],
  [[[1,17],[5,10],[12,6],[24,4],[33,7],[35,14],[31,20],[23,23],[9,23],[3,21],[1,17]],[[9,8],[13,13]],[[17,6],[21,12]],[[26,5],[29,10]]],
  [[[8,9],[29,9],[31,24],[6,24],[8,9]],[[12,10],[12,4],[16,1],[21,1],[25,4],[25,10]]],
  [[[11,2],[5,4],[1,10],[7,14],[11,11],[11,23],[25,23],[25,11],[29,14],[35,10],[31,4],[25,2],[21,6],[15,6],[11,2]]],
  [[[18,5],[9,2],[1,3],[1,19],[8,19],[18,23],[27,19],[35,19],[35,3],[27,2],[18,5],[18,23]]],
  [[[18,24],[18,13],[12,13],[8,9],[10,6],[15,6],[15,2],[21,2],[21,6],[26,6],[28,9],[24,13],[18,13]],[[18,19],[25,16],[29,16]]],
  [[[5,4],[29,4],[31,8],[29,12],[5,12],[5,4]],[[8,12],[8,21]],[[13,12],[13,21]],[[18,12],[18,21]],[[23,12],[23,21]],[[28,12],[28,21]]],
];

export function drawStorefrontMask(canvas) {
  canvas.width = ATLAS_WIDTH;
  canvas.height = ATLAS_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently:true });
  if (!ctx) return null;
  ctx.fillStyle = ctx.strokeStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const [language, locale] of storefrontLocales.entries()) for (let activity=0;activity<storefrontCategories.length;activity++) {
    const index = language*storefrontCategories.length + activity;
    const x = index%COLUMNS*CELL_WIDTH, y = Math.floor(index/COLUMNS)*CELL_HEIGHT;
    if (locale==='symbol') {
      ctx.beginPath();
      for (const stroke of MARKS[activity]) {
        const [start,...points] = stroke;
        ctx.moveTo(x+78+start[0],y+6+start[1]);
        for (const [px,py] of points) ctx.lineTo(x+78+px,y+6+py);
      }
      ctx.stroke();
      continue;
    }
    ctx.direction = locale==='ar' ? 'rtl' : 'ltr';
    ctx.font = activity===2||activity===3||activity===6 ? 'bold 24px Georgia, serif' : 'bold 23px system-ui, sans-serif';
    ctx.fillText(LETTERING[locale][activity],x+CELL_WIDTH/2,y+CELL_HEIGHT/2,170);
  }
  ctx.direction='ltr';
  for(const [i,note] of notes.entries()){
    ctx.font=i%2?'italic bold 23px Georgia, serif':'bold 24px system-ui, sans-serif';
    ctx.fillText(note,(i+.5)*CELL_WIDTH,(SIGN_ROWS+.5)*CELL_HEIGHT,170);
  }
  const image = ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const mask = new Uint8Array(canvas.width*canvas.height);
  for(let i=0;i<mask.length;i++)mask[i]=image[i*4+3];
  return mask;
}

export function storefrontTexture(mask) {
  if(!(mask instanceof Uint8Array)||mask.length!==ATLAS_WIDTH*ATLAS_HEIGHT)return null;
  const texture=new THREE.DataTexture(mask,ATLAS_WIDTH,ATLAS_HEIGHT,THREE.RedFormat);
  texture.name='procedural-storefront-lettering';
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.magFilter=THREE.LinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

export const storefrontSignFunctions = /* glsl */`
  uniform sampler2D zeranaStorefrontSigns;
  vec3 survivorNotice(vec3 base,vec2 uv,float note,vec2 meters,vec2 pixel){
    float angle=.08*(fract(note*1.723)-.5);
    uv=mat2(1.,angle*4.,-angle*.25,1.)*(uv-.5)+.5;
    vec2 sampleUv=vec2(1.-uv.x,1.-uv.y);
    float mip=clamp(log2(max(1.,pixel.x*192.)),0.,2.);
    vec2 atlas=(vec2(note,${SIGN_ROWS}.)+clamp(sampleUv,.01,.99))/vec2(${COLUMNS}.,${ROWS}.);
    float letters=textureLod(zeranaStorefrontSigns,atlas,mip).r;
    vec2 grain=textureLod(zeranaBuildingGrain,meters*vec2(1.7,2.1),mip).rg;
    float edge=min(min(uv.y,1.-uv.y),3.*min(uv.x,1.-uv.x));
    float paper=smoothstep(.018,.056,edge+.17*(grain.r-.48)-.07*step(.74,grain.g));
    vec3 paint=mix(vec3(.39,.052,.022),vec3(.023,.043,.049),step(.5,mod(note,2.)));
    float wear=.54+.42*grain.g;
    if(mod(note,2.)<.5)return mix(base,paint,letters*wear*paper);
    vec3 sheet=vec3(.84,.72,.48)*(.77+.21*grain.r);
    return mix(base,mix(sheet,paint,letters),paper*wear);
  }
  float zeranaStorefrontInk(float slot,vec2 uv,vec2 pixel,vec2 meters) {
    if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))return 0.;
    float index=slot-${STOREFRONT_SLOT}.;
    vec2 grid=vec2(${COLUMNS}.,${ROWS}.);
    vec2 tile=vec2(mod(index,grid.x),floor(index/grid.x));
    vec2 glyph=vec2(1.-uv.x,1.-uv.y);
    vec2 width=pixel*vec2(${CELL_WIDTH}.,${CELL_HEIGHT}.);
    float mip=clamp(log2(max(1.,max(width.x,width.y))),0.,3.);
    float ink=textureLod(zeranaStorefrontSigns,(tile+glyph)/grid,mip).r;
    if(ink<.002)return 0.;
    vec2 wear=texture2D(zeranaBuildingGrain,meters*vec2(1.4,2.1)).rg;
    return ink*mix(.52,.92,smoothstep(.22,.71,.64*wear.r+.36*wear.g));
  }
`;
