import { packetCacheKey, packetDigest, validatePacket } from './packet.mjs';
import { STREAM_LIMITS } from '../../src/streaming/selection.ts';

const MAGIC=0x5a545031; // ZTP1
const HEADER_BYTES=8;
const MAX_FILE=STREAM_LIMITS.reservedCellBytes*2;
const MAX_MANIFEST=512*1024;
export const PREPARED_TILE_MANIFEST='zerana-prepared-terrain-v1';
const types={Float32Array,Float64Array,Int32Array,Uint32Array,Uint16Array,Uint8Array};
const textEncoder=new TextEncoder();
const textDecoder=new TextDecoder('utf-8',{fatal:true});

function configuredRevision(value) {
  return typeof value==='string'&&/^[a-zA-Z0-9._-]{1,64}$/.test(value)&&value!=='.'&&value!=='..';
}

export function preparedTilePath(job,revision) {
  const {id,subdivisions,profile}=job;
  if(job.source!=='synthetic'||!configuredRevision(revision)||
    !['flat','waves','district','engineering','engineering-raw'].includes(profile))
    throw new Error('PREPARED_TILE_SOURCE');
  return `${revision}/${profile}/${id.level}/${id.x}/${id.y}/n${subdivisions}.ztp`;
}

export async function encodePreparedTile(job,bundle) {
  if(job.source!=='synthetic')throw new Error('PREPARED_TILE_SOURCE');
  validatePacket(bundle,job);
  const chunks=[];
  let offset=0;
  const meta=textEncoder.encode(JSON.stringify({key:packetCacheKey(job),digest:await packetDigest(bundle),bundle},(_,value)=>{
    const type=value?.constructor?.name;
    if(!ArrayBuffer.isView(value)||!Object.hasOwn(types,type))return value;
    const bytes=new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
    const entry={typed:type,offset,count:value.length};
    chunks.push(bytes);
    offset+=bytes.byteLength;
    return entry;
  }));
  if(meta.length+offset+HEADER_BYTES>MAX_FILE)throw new Error('PREPARED_TILE_SIZE');
  const bytes=new Uint8Array(meta.length+offset+HEADER_BYTES);
  const header=new DataView(bytes.buffer);
  header.setUint32(0,MAGIC);
  header.setUint32(4,meta.length);
  bytes.set(meta,HEADER_BYTES);
  let cursor=HEADER_BYTES+meta.length;
  for(const chunk of chunks){
    bytes.set(chunk,cursor);
    cursor+=chunk.length;
  }
  return bytes;
}

export async function decodePreparedTile(job,bytes) {
  if(job.source!=='synthetic')throw new Error('PREPARED_TILE_SOURCE');
  if(!(bytes instanceof Uint8Array)||bytes.length<HEADER_BYTES||bytes.length>MAX_FILE)
    throw new Error('PREPARED_TILE_SIZE');
  const header=new DataView(bytes.buffer,bytes.byteOffset,HEADER_BYTES);
  const metaEnd=HEADER_BYTES+header.getUint32(4);
  if(header.getUint32(0)!==MAGIC||metaEnd>=bytes.length)throw new Error('PREPARED_TILE_FORMAT');
  let cursor=metaEnd;
  const {key,digest,bundle}=JSON.parse(textDecoder.decode(bytes.subarray(HEADER_BYTES,metaEnd)),(_,value)=>{
    if(!value||typeof value!=='object'||!Object.hasOwn(value,'typed'))return value;
    const Type=Object.hasOwn(types,value.typed)&&types[value.typed];
    if(!Type||!Number.isSafeInteger(value.count)||value.count<0||
      !Number.isSafeInteger(value.offset)||metaEnd+value.offset!==cursor||
      value.count>Math.floor((bytes.length-cursor)/Type.BYTES_PER_ELEMENT))
      throw new Error('PREPARED_TILE_BUFFER');
    const end=cursor+Type.BYTES_PER_ELEMENT*value.count;
    const buffer=bytes.slice(cursor,end).buffer;
    cursor=end;
    return new Type(buffer);
  });
  if(cursor!==bytes.length||key!==packetCacheKey(job))throw new Error('PREPARED_TILE_KEY');
  validatePacket(bundle,job);
  if(digest!==await packetDigest(bundle))throw new Error('PREPARED_TILE_DIGEST');
  return bundle;
}

async function readBytes(stream,limit) {
  const reader=stream.getReader(),chunks=[];
  let length=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>limit)throw new Error('PREPARED_TILE_SIZE');
      chunks.push(value);
    }
  }catch(error){
    await reader.cancel().catch(()=>{});
    throw error;
  }finally{
    reader.releaseLock();
  }
  const bytes=new Uint8Array(length);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return bytes;
}

export class PreparedTileSource {
  constructor({base,revision,fetcher=(url,options)=>globalThis.fetch(url,options)}={}) {
    if(!base||!configuredRevision(revision))return;
    const url=new URL(base,globalThis.location?.href);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)
      throw new Error('PREPARED_TILE_BASE');
    if(!url.pathname.endsWith('/'))url.pathname+='/';
    this.base=url;
    this.revision=revision;
    this.fetcher=fetcher;
  }

  manifest(signal) {
    this.index??=(async()=>{
      const url=new URL(`${this.revision}/manifest.json`,this.base);
      const bytes=await this.fetchBytes(url,MAX_MANIFEST,signal,900);
      if(!bytes)return new Set();
      const data=JSON.parse(textDecoder.decode(bytes));
      if(data?.schema!==PREPARED_TILE_MANIFEST||data.revision!==this.revision||
        !Array.isArray(data.tiles)||data.tiles.length>8192||data.tiles.some(path=>typeof path!=='string'||
          !/^[a-z-]+\/\d{1,2}\/\d{1,8}\/\d{1,8}\/n(?:16|32)\.ztp$/.test(path)))
        return new Set();
      return new Set(data.tiles.map(path=>`${this.revision}/${path}`));
    })().catch(()=>{
      if(signal.aborted)this.index=null;
      return new Set();
    });
    return this.index;
  }

  async load(job,signal) {
    if(!this.base||job.source!=='synthetic'||job.probe)return null;
    const path=preparedTilePath(job,this.revision);
    try {
      const available=await this.manifest(signal);
      signal.throwIfAborted();
      if(!available.has(path))return null;
      let bytes=await this.fetchBytes(new URL(path,this.base),MAX_FILE,signal,1200);
      if(bytes?.[0]===0x1f&&bytes[1]===0x8b){
        const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        bytes=await readBytes(stream,MAX_FILE);
      }
      signal.throwIfAborted();
      return bytes&&await decodePreparedTile(job,bytes);
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }

  async fetchBytes(url,limit,signal,timeout) {
    const response=await this.fetcher(url,{credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)])});
    if(!response.ok||!response.body)return null;
    if(Number(response.headers.get('content-length'))>limit){
      await response.body.cancel();
      return null;
    }
    return readBytes(response.body,limit);
  }
}
