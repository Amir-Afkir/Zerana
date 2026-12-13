import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { LoadingManager, SRGBColorSpace } from 'three';

const atlases={
  oak:new URL('../assets/streets/oak-canopy.ktx2',import.meta.url),
  pine:new URL('../assets/streets/pine-canopy.ktx2',import.meta.url),
};

export async function compressedCanopy(renderer){
  const [{default:transcoderJS},{default:transcoderWASM}]=await Promise.all([
    import('three/addons/libs/basis/basis_transcoder.js?url'),
    import('three/addons/libs/basis/basis_transcoder.wasm?url'),
  ]);
  // Let Vite fingerprint both files, including on deployments below /v2/.
  const manager=new LoadingManager();
  manager.setURLModifier(url=>url==='basis_transcoder.js'?transcoderJS:
    url==='basis_transcoder.wasm'?transcoderWASM:url);
  const loader=new KTX2Loader(manager).detectSupport(renderer).setWorkerLimit(1);
  return {
    async load(species){
      const texture=await loader.loadAsync(atlases[species].href);
      if(!texture.isCompressedTexture||texture.image.width!==1344||texture.mipmaps.length<2){
        texture.dispose();
        throw new Error('CANOPY_FORMAT');
      }
      texture.colorSpace=SRGBColorSpace;
      return texture;
    },
    dispose(){loader.dispose();},
  };
}
