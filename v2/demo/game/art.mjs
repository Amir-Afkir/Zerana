import { drawIntroScene } from './intro.mjs';

const images = import.meta.glob([
  '../assets/cinematic/intro-*-comics.webp',
  '../assets/cinematic/van-*-comics.webp',
], { eager: true, import: 'default', query: '?url' });
const shotUrl = scene => images[`../assets/cinematic/${scene}-comics.webp`];

export class IntroArt {
  constructor(stage, canvas, image) {
    Object.assign(this, { stage, canvas, image });
    this.cache = new Map();
  }

  preload(scene) {
    const url = shotUrl(scene);
    if (!url) return;
    if (!this.cache.has(url)) {
      const image = new Image();
      const entry = {};
      entry.ready = new Promise(resolve => {
        image.onload = () => { entry.url = url; resolve(url); };
        image.onerror = () => resolve();
      });
      image.src = url;
      this.cache.set(url, entry);
    }
    return this.cache.get(url);
  }

  show(scene) {
    this.scene = scene;
    this.stage.hidden = !scene;
    this.stage.dataset.shot = scene ?? '';
    if (!scene) return;
    const asset = this.preload(scene);
    if (asset?.url) {
      this.display(asset.url);
      return;
    }
    this.image.hidden = true;
    this.canvas.hidden = false;
    this.resize();
    void asset?.ready.then(url => {
      if (url && this.scene === scene) this.display(url);
    });
  }

  display(url) {
    this.image.src = url;
    this.image.hidden = false;
    this.canvas.hidden = true;
  }

  resize() {
    if (this.scene && !this.canvas.hidden) drawIntroScene(this.canvas, this.scene);
  }
}
