import {findLandmarkPlace} from './landmark-places.mjs';
import { ADDRESS_MAX_LENGTH, forwardGeocode } from './mapbox-geocoding.mjs';

const errors = {
  ADDRESS_QUERY: 'Vérifiez l’adresse. Limitez la saisie à 20 mots, sans point-virgule.',
  PUBLIC_MAPBOX_TOKEN_REQUIRED: 'Un token public Mapbox est nécessaire pour chercher une adresse.',
  ADDRESS_AUTH: 'Mapbox refuse le token public utilisé pour la recherche.',
  ADDRESS_RATE_LIMIT: 'Limite de recherche Mapbox atteinte. Réessayez dans un instant.',
  ADDRESS_TIMEOUT: 'Délai de recherche dépassé. Réessayez.',
};

/** Native form and buttons keep address selection separate from game controls. */
export class AddressSearch {
  constructor({form,input,submit,status,results,getToken,onSelect,geocode=forwardGeocode,autoSuggest=false}) {
    Object.assign(this,{form,input,submit,status,results,getToken,onSelect,geocode});
    this.events = new AbortController();
    this.pending = null;
    this.selection = null;
    this.candidates = [];
    this.buttons = [];
    const options = {signal:this.events.signal};
    form.addEventListener('submit',event=>{
      event.preventDefault();
      void this.search();
    },options);
    input.addEventListener('input',()=>{
      this.clear();
      if(autoSuggest&&input.value.trim().length>=4){
        this.suggestTimer=setTimeout(()=>void this.search({suggest:true}),650);
      }
    },options);
    for (const container of [form,results]) {
      container.addEventListener('keydown',event=>this.onKey(event),options);
    }
    results.addEventListener('click',event=>{
      const button = event.target?.closest?.('button');
      const index = this.buttons.indexOf(button);
      if (index>=0) void this.choose(this.candidates[index]);
    },options);
  }

  message(text,error=false) {
    this.status.textContent = text;
    this.status.classList.toggle('error',error);
  }

  loading(active) {
    this.submit.disabled = active;
    this.form.setAttribute('aria-busy',String(active));
  }

  clear({resetInput=false}={}) {
    clearTimeout(this.suggestTimer);
    this.pending?.abort();
    this.pending = null;
    this.selection = null;
    this.candidates = [];
    this.buttons = [];
    this.results.hidden = true;
    this.results.replaceChildren();
    if (resetInput) this.input.value = '';
    this.message('');
    this.loading(false);
  }

  async search({suggest=false}={}) {
    this.clear();
    const controller = new AbortController();
    this.pending = controller;
    const shouldFocus = this.form.contains(this.form.ownerDocument.activeElement);
    this.loading(true);
    this.message('Recherche en cours…');
    try {
      const local=findLandmarkPlace(this.input.value);
      const candidates = local ? [local] : await this.geocode(this.input.value,this.getToken(),{signal:controller.signal,autocomplete:suggest});
      if (this.pending!==controller) return;
      if (!candidates.length) {
        this.message('Aucun lieu trouvé. Indiquez la ville ou le code postal.');
        return;
      }
      this.show(candidates);
      this.message(`${candidates.length} résultat${candidates.length===1?'':'s'}. Sélectionnez un lieu.`);
      const active = this.form.ownerDocument.activeElement;
      if (!suggest && shouldFocus && (this.form.contains(active) || active===this.form.ownerDocument.body)) {
        this.buttons[0]?.focus({preventScroll:true});
      }
    } catch (error) {
      if (this.pending!==controller) return;
      this.message(errors[error?.message] ?? 'La recherche d’adresse est indisponible pour le moment.',true);
    } finally {
      if (this.pending===controller) {
        this.pending = null;
        this.loading(false);
      }
    }
  }

  show(candidates) {
    this.candidates = candidates;
    const document = this.results.ownerDocument;
    const rows = candidates.map(candidate=>{
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = candidate.label;
      this.buttons.push(button);
      li.append(button);
      return li;
    });
    this.results.replaceChildren(...rows);
    this.results.hidden = false;
  }

  onKey(event) {
    event.stopPropagation();
    if (event.key==='Escape' && (this.pending || !this.results.hidden)) {
      event.preventDefault();
      this.clear();
      this.input.focus({preventScroll:true});
      return;
    }
    const count = this.buttons.length;
    if (!count || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    const active = this.buttons.indexOf(event.target);
    if (active<0 && ['Home','End'].includes(event.key)) return;
    event.preventDefault();
    const index = event.key==='Home' ? 0 : event.key==='End' ? count-1
      : event.key==='ArrowUp' ? (active<0?count-1:(active+count-1)%count) : (active+1)%count;
    this.buttons[index].focus({preventScroll:true});
  }

  async choose(result) {
    const query=this.input.value.trim();
    this.clear();
    const selection = this.selection = Symbol();
    this.input.value = result.label.slice(0,ADDRESS_MAX_LENGTH);
    try {
      this.message('Lieu sélectionné.');
      await this.onSelect(result,query);
    } catch {
      if (this.selection===selection) {
        this.message('Le lieu a été trouvé, mais son chargement a échoué.',true);
      }
    }
  }

  dispose() {
    this.events.abort();
    this.clear({resetInput:true});
  }
}
