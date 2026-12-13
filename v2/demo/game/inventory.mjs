import { GOODS } from './expedition.mjs';
import { FINDS } from './shelter-state.mjs';

const slots = [
  { id: 'weapon', label: 'Corps à corps', item: 'bat', name: 'Batte de baseball' },
  { id: 'pulse', label: 'À distance', item: 'pulse', name: 'Pistolet à impulsions', detail: 'Le bruit attire les zombies' },
  { id: 'aid', label: 'Soin', item: 'bandage', name: 'Bandage' },
  { id: 'tool', label: 'Outil', item: 'flashlight', name: 'Lampe torche', detail: 'Vise le sol pour la poser' },
  { id: 'radio', label: 'Radio', item: 'radio', name: 'Radio de Nadir', detail: 'Canal 7' },
];

export const SUPPLIES = Object.freeze({
  water: { label:FINDS.water, health:8 }, cannedFood: { label:FINDS.cannedFood, health:16 },
  medicine: { label:FINDS.medicine, detail:'Arrête l’infection', treatment:true },
});

export function normalizeInventory(saved) {
  const items = Object.fromEntries([...slots.map(slot=>slot.item),...Object.keys(GOODS).filter(id=>id!=='bandage')].flatMap(item => {
    const quantity = saved?.items?.[item];
    return Number.isSafeInteger(quantity) && quantity > 0 ? [[item, quantity]] : [];
  }));
  if (!saved) items.radio = 1;
  const selected = slots.find(slot => slot.item === saved?.equipped && items[slot.item]);
  const equipped = saved?.equipped === null ? null : selected?.item ?? slots.find(slot => items[slot.item])?.item ?? null;
  items.bat ??= 1;
  items.pulse ??= 1;
  return { items, equipped };
}

export function directionSlot(x, y) {
  if (Math.max(Math.abs(x), Math.abs(y)) < .38) return null;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? 'aid' : 'radio';
  if (y > 0) return 'tool';
  return x > .08 ? 'pulse' : 'weapon';
}

export class InventoryView {
  constructor({ wheel, title, toggle, activeIcon, activeName, activeDetail, count, list, status, onEquip, onConsume }) {
    Object.assign(this, { wheel, title, toggle, activeIcon, activeName, activeDetail, count, status });
    this.sectors = new Map(Array.from(wheel.querySelectorAll('[data-slot]'), button => [button.dataset.slot, button]));
    this.rows = new Map();
    this.supplies = new Map();
    for (const slot of slots) {
      const { id } = slot;
      const row = document.createElement('li');
      row.innerHTML = `<span class="game-item-icon" data-icon="${id}" aria-hidden="true"></span>
        <div><small>${slot.label}</small><strong></strong><span></span></div>
        <button type="button" class="game-secondary">Équiper</button>`;
      const button = row.querySelector('button');
      button.addEventListener('click', () => onEquip(id));
      this.rows.set(id, row);
      list.append(row);
    }
    for (const [id,{label,treatment}] of Object.entries(SUPPLIES)) {
      const row=document.createElement('li');
      row.innerHTML='<span class="game-item-icon" data-icon="supply" aria-hidden="true"></span><div><small>Vivres</small><strong></strong><span></span></div><button type="button" class="game-secondary">Utiliser</button>';
      row.querySelector('strong').textContent=label;
      if (treatment) {
        row.querySelector('small').textContent='Médicament';
        row.querySelector('.game-item-icon').dataset.icon='aid';
      }
      const button=row.querySelector('button');
      button.setAttribute('aria-label',`Utiliser ${label}`);
      button.addEventListener('click',()=>onConsume(id));
      row.hidden=true;
      list.append(row);
      this.supplies.set(id,row);
    }
    const wood = document.createElement('li');
    wood.innerHTML = '<span class="game-item-icon" data-icon="wood" aria-hidden="true"></span><div><small>Matériau</small><strong></strong><span>Pour renforcer ou réparer une porte</span></div><span></span>';
    wood.querySelector('strong').textContent = FINDS.wood;
    wood.hidden = true;
    list.append(wood);
    this.wood = wood;
  }

  render(inventory) {
    this.inventory = inventory;
    const active = slots.find(slot => slot.item === inventory.equipped);
    this.activeIcon.dataset.icon = active?.id ?? '';
    this.activeIcon.hidden = !active;
    this.activeName.textContent = active?.name ?? 'Mains libres';
    this.activeDetail.textContent = active?.detail ?? '';
    this.activeDetail.hidden = !active?.detail;
    const quantity = inventory.items[active?.item] ?? 0;
    this.count.hidden = quantity < 2;
    this.count.textContent = `×${quantity}`;
    for (const { id, item, name, label, detail } of slots) {
      const quantity = inventory.items[item] ?? 0;
      const equipped = inventory.equipped === item;
      const sector = this.sectors.get(id);
      sector.setAttribute('aria-label', quantity ? name : `${label} · emplacement vide`);
      sector.setAttribute('aria-disabled', String(!quantity));
      sector.toggleAttribute('data-equipped', equipped);
      const row = this.rows.get(id);
      row.dataset.empty = String(!quantity);
      row.querySelector('strong').textContent = quantity ? name : 'Emplacement vide';
      row.querySelector('div > span').textContent = quantity ? [detail, quantity > 1 ? `×${quantity}` : ''].filter(Boolean).join(' · ') : '';
      const button = row.querySelector('button');
      button.hidden = !quantity;
      button.textContent = equipped ? 'Équipé' : 'Équiper';
      button.setAttribute('aria-label', equipped ? `${name} · objet équipé` : `Équiper ${name}`);
      button.setAttribute('aria-pressed', String(equipped));
    }
    for (const [id,row] of this.supplies) {
      const quantity=inventory.items[id]??0;
      row.hidden=!quantity;
      row.querySelector('div > span').textContent=[SUPPLIES[id].detail,`×${quantity}`].filter(Boolean).join(' · ');
    }
    this.wood.hidden = !inventory.items.wood;
    this.wood.lastElementChild.textContent = `×${inventory.items.wood ?? 0}`;
  }

  select(id) {
    if (this.selected === id) return;
    this.selected = id;
    const slot = slots.find(slot => slot.id === id);
    this.title.textContent = slot ? this.inventory.items[slot.item] ? slot.name : `${slot.label} vide` : 'Accès rapide';
    for (const [key, button] of this.sectors) button.toggleAttribute('data-selected', key === id);
  }

  setOpen(open) {
    this.wheel.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      this.selected = undefined;
      this.select(slots.find(slot => slot.item === this.inventory.equipped)?.id ?? null);
    }
  }

  equip(id) {
    const slot = slots.find(slot => slot.id === id);
    if (!slot || !this.inventory.items[slot.item] || this.inventory.equipped === slot.item) return false;
    this.inventory.equipped = slot.item;
    this.render(this.inventory);
    this.status.textContent = `Objet équipé · ${slot.name}`;
    return true;
  }
}
