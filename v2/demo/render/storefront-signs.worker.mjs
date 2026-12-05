import { drawStorefrontMask } from './storefront-signs.mjs';

const mask=drawStorefrontMask(new OffscreenCanvas(1,1));
self.postMessage(mask,mask ? [mask.buffer] : []);
