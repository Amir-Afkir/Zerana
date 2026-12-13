import {chapter, decide, dispatch, emergencySupply, eventFor, radioRange, ready} from './channel-seven.mjs';
import { accessible, capacity, canStore, condition, crafts, enough, loadKg } from './fieldwork.mjs';
import { GOODS, damageSummary, awaitingRegister, requestCopy, dailyCache, improve, radioBrief, transfer, transferable, tune } from './expedition.mjs';

export function renderExpedition(panel,context,record,commit,message=''){
  const expanded=panel.querySelector('.workshop')?.open&&panel.closest('dialog')?.open;
  panel.replaceChildren();
  panel.hidden=!context;
  if(!context)return;
  const {state,base,home,room,foot,origin,outside,daytime,driving}=context;
  const items=record.inventory.items;
  const brief=radioBrief(state,home,base?.id,items);
  const el=(parent,tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    if(cls)node.className=cls;
    parent.append(node);
    return node;
  };
  const button=(parent,text,action,success,disabled=false)=>{
    const node=el(parent,'button',text,'game-secondary');
    node.type='button';
    node.disabled=disabled;
    node.addEventListener('click',()=>{
      if(!panel.contains(node)||!panel.closest('dialog')?.open)return;
      if(action()){
        commit();
        renderExpedition(panel,context,record,commit,success);
      }
    });
  };
  function storage(stock,limit,trunk){
    const goods=Object.keys(GOODS).filter(id=>items[id]||stock[id]);
    if(!goods.length&&!trunk)el(panel,'p','Rapporte des provisions pour remplir cette réserve.');
    if(!goods.length)return;
    const target=trunk?'Coffre':'Réserve';
    const group=el(panel,'section',null,'storage');
    const toggle=el(group,'label',null,'stack-mode');
    const location=trunk?'trunkStacks':'shelterStacks';
    const check=el(toggle,'input');
    check.type='checkbox';
    check.setAttribute('aria-description','Chaque bouton indique la quantité transférable selon la place disponible.');
    check.checked=!!context[location];
    el(toggle,'span','Transférer par pile');
    const rows=[];
    for(const id of goods){
      const line=el(group,'div',null,'field-row');
      const name=el(line,'span',GOODS[id]);
      el(name,'small','Sac '+(items[id]??0)+' · '+target+' '+(stock[id]??0));
      for(const deposit of [true,false]){
        const [from,to,kg]=deposit?[items,stock,limit]:[stock,items,Infinity];
        const verb=deposit?(trunk?'Ranger':'Déposer'):(trunk?'Reprendre':'Prendre');
        const control=el(line,'button',verb,'game-secondary');
        control.type='button';
        const max=transferable(from,to,id,kg);
        control.disabled=!max;
        let amount;
        rows.push(()=>{
          amount=check.checked?max:1;
          control.textContent=verb+(check.checked&&max?' ×'+max:'');
          control.setAttribute('aria-label',control.textContent+' · '+GOODS[id]);
        });
        control.addEventListener('click',()=>{
          if(!panel.contains(control)||!panel.closest('dialog')?.open||!transfer(from,to,id,amount,kg))return;
          const top=panel.scrollTop;
          commit();
          renderExpedition(panel,context,record,commit,GOODS[id]+' ×'+amount+(deposit?(trunk?' dans le coffre':' en réserve'):' dans le sac'));
          panel.scrollTop=top;
        });
      }
    }
    const refresh=()=>rows.forEach(row=>row());
    check.addEventListener('change',()=>{
      context[location]=check.checked;
      refresh();
    });
    refresh();
  }
  if(context.boards)el(panel,'p',context.boards===2?'Fenêtre protégée · deux planches':'Fenêtre fragile · une planche');
  if(context.shade){
    const {shade,windowId}=context;
    const closed=shade.includes(windowId);
    button(panel,closed?'Ouvrir les rideaux':'Tirer les rideaux',()=>{
      if(closed)shade.splice(shade.indexOf(windowId),1);
      else shade.push(windowId);
      context.close();
      return true;
    });
  }
  if(context.crossWindow)button(panel,'Franchir la baie',()=>{
    if(context.crossWindow())context.close();
    return false;
  });
  else if(context.pane&&!context.boards)el(panel,'p','Franchissement impossible. Vérifie la hauteur, le cadre et la réception.','field-muted');
  if(context.zone)el(panel,'small',context.zone.toUpperCase()+'   /   PLAN ESTIMÉ');
  if(brief){
    const band=el(panel,'section',null,'radio-brief');
    el(band,'small','NADIR   /   CANAL 7     •     JOUR '+state.day);
    el(band,'h3',brief.title);
    if(eventFor(state.day))el(band,'small',eventFor(state.day));
    el(band,'p',brief.voice);
    el(band,'p',brief.objective,'field-task');
    if(awaitingRegister(state)&&daytime&&outside&&!driving&&origin){
      const inRange=Math.hypot(foot.xMeters-origin.xMeters,foot.yMeters-origin.yMeters,foot.zMeters-origin.zMeters)>=radioRange(state.day);
      button(band,'Recevoir une copie par radio',()=>requestCopy(state,foot,origin),'Copie reçue. Retourne au refuge.',!inRange);
    }
    el(band,'p','Dernière nuit  ·  '+damageSummary(state.report),'field-muted');
  }
  const archive=state.journal;
  if(archive.done.length||state.signal){
    const stack=el(panel,'details',null,'radio-log');
    el(stack,'summary','Transmissions conservées · '+(archive.done.length+Number(!!state.signal)));
    if(state.signal)el(stack,'p',state.signal==='relay'?'J3 · Relais actif. Portée de détection de 70 m.':'J3 · Colis médical reçu.');
    for(const day of archive.done.toReversed()){
      const [,title,voice]=chapter(day);
      el(stack,'small','J'+day+'  /  '+title);
      el(stack,'p',voice);
      if(day===10)el(stack,'p',(state.original?'Registre original':'Copie radio')+' · Le convoi a quitté la place avant la sirène. Ceux qui restaient ont suivi le canal 7.');
      if(day===21)el(stack,'p','Dossier gris · La lumière éloigne les infectés à l’aube. Elle ne soigne personne. Garde un antidote.');
      if(day===14&&archive.aid)el(stack,'p','Accusé de réception · Le traitement est arrivé à temps.');
    }
  }
  if(message)el(panel,'p',message,'field-result').setAttribute('role','status');
  if(base){
    el(panel,'h3',base.id===home?'Réserve du refuge':'Réserve secondaire');
    const used=loadKg(base.stock);
    el(panel,'p',used.toFixed(1)+' / '+capacity(base)+' kg','field-muted');
    storage(base.stock,capacity(base),false);
    if(state.day>=2){
      el(panel,'p','Renforts  ·  '+base.braces+' coups absorbables   /   Rations  ·  '+base.meals,'field-muted');
      button(panel,'Caler les portes · 1 planche',()=>improve(state,base,'wood'),'Trois impacts supplémentaires absorbés.',!base.stock.wood||base.braces>=6);
      button(panel,'Préparer une ration · 1 conserve',()=>improve(state,base,'food'),'Cette nuit, la ration rendra 20 points de vie.',!base.stock.cannedFood||base.meals>=3);
    }
    const chapterToday=chapter(state.day);
    if(chapterToday&&!state.journal.done.includes(state.day)){
      const message=(state.day===14?'Donner un antidote':'Répondre à Nadir')+' · '+GOODS[chapterToday[4]];
      const space=canStore(base,chapterToday[4],state.day===14?chapterToday[3]:undefined);
      if(!space)el(panel,'p','Libère de la place dans la réserve pour la livraison.');
      button(panel,message,()=>dispatch(state,base,items,context.car),'Message transmis.',!space||!ready(state,base,items,context.car));
    }
    if(state.day>=30&&!state.journal.outcome){
      el(panel,'h3','Une décision permanente');
      button(panel,'Garder le phare · colis et hordes',()=>decide(state,base,'beacon'),'Le phare émet.');
      button(panel,'Couper le signal · nuits plus calmes',()=>decide(state,base,'silence'),'Le relais se tait.');
    }
    if(state.day>=3&&state.found&&!state.signal){
      el(panel,'h3','Une seule transmission');
      el(panel,'p','Choisis entre un relais permanent de détection et une cache de secours.');
      button(panel,'Relais · alertes à 70 m',()=>tune(state,base,'relay'),'Relais actif sur la mini-carte.');
      button(panel,'Cache · un antidote',()=>tune(state,base,'cache'),'Antidote déposé dans la réserve.',!canStore(base,'medicine'));
    }
  }else if(home){
    el(panel,'p',room===home?'Approche-toi du tapis pour accéder aux réserves.':'Dépose tes trouvailles près du tapis de ton refuge.','field-muted');
  }
  if(home&&state.day>=2&&state.claimed<state.day&&daytime&&outside&&!driving&&origin&&
      Math.hypot(foot.xMeters-origin.xMeters,foot.yMeters-origin.yMeters,foot.zMeters-origin.zMeters)>=18){
    el(panel,'h3','Colis de secours');
    el(panel,'p','Choisis une ressource pour aujourd’hui.');
    for(const id of new Set(['wood','cannedFood','water',emergencySupply(state.day)].filter(k=>Object.hasOwn(GOODS,k))))button(panel,GOODS[id],()=>dailyCache(state,state.day,foot,origin,id,items),GOODS[id]+' dans le sac.');
  }
  if(context.stealthKey)el(panel,'p',context.stealthKey+' · Marche furtive, moins de bruit et de visibilité.','field-muted');
  const n=record.needs;
  el(panel,'h3','État du survivant');
  const pct=v=>Math.round(100*v)+' %';
  el(panel,'p','Faim '+pct(n.hunger)+' · Soif '+pct(record.thirst??0)+' · Sommeil '+pct(n.sleep)+' · Froid '+pct(n.cold)+' · Stress '+pct(n.stress),'field-muted');
  if(condition(n))el(panel,'p',condition(n));
  if(items.bandage)button(panel,'Utiliser un bandage',()=>{
    if(!items.bandage||(!n.wound&&record.health>=100))return false;
    if(!--items.bandage)delete items.bandage;
    n.wound=0;
    record.health=Math.min(100,record.health+18);
    return true;
  },'Blessure pansée.',!n.wound&&record.health>=100);
  for(const [id,title] of [['knit','Bonnet · protection contre le froid'],['harness','Sangle · 5 kg de plus avant de ralentir']]){
    if(!record.clothes?.[id])continue;
    const worn=record.clothes[id]==='on';
    button(panel,(worn?'Retirer':'Équiper')+' · '+title,()=>{
      record.clothes[id]=worn?'off':'on';
      return true;
    });
  }
  if(context.base&&context.base.id!==home)el(panel,'p',context.safe?
    'Tu peux dormir ici. La ration de cet abri sera utilisée la nuit, une fois par nuit au maximum.':
    'Pour te reposer, ferme les accès, dégage le tapis et vérifie que tu es seul.','field-muted');
  const extra=Object.keys(GOODS).filter(id=>items[id]&&!['water','wood','bandage','medicine','cannedFood'].includes(id));
  if(extra.length)el(panel,'p',extra.map(id=>GOODS[id]+' ×'+items[id]).join(' · '));
  const {car}=context;
  if(car){
    const limit={estate:38,hatchback:18,cab:25}[car.pose.body];
    const {stock,searched}=car.cargo;
    const weight=loadKg(stock);
    const model={estate:'Break',hatchback:'Compacte',cab:'Taxi'}[car.pose.body];
    el(panel,'h3',model+' · Coffre '+weight.toFixed(1)+' / '+limit+' kg');
    el(panel,'p','Réservoir '+pct(car.fuel)+' · Moteur '+pct(car.condition)+' · Batterie '+pct(car.battery)+' · Pneus '+pct(car.tyres),'field-muted');
    if(!driving&&!searched){
      button(panel,'Fouiller le coffre · 2 s',()=>context.trunk());
    }else if(!driving){
      if(!weight)el(panel,'p','Coffre vide','field-muted');
      storage(stock,limit,true);
    }else el(panel,'p','Sors du véhicule pour accéder au coffre et aux réparations.');
  }
  if(base){
    const {gear}=base;
    const fitted=Object.keys(gear).filter(k=>gear[k]===true&&crafts[k]);
    if(fitted.length)el(panel,'p','Installations · '+fitted.map(k=>({locker:'étagère',cot:'lit',rain:'eau '+pct(gear.water),
      lamp:'veilleuse '+pct(gear.charge),solar:'panneau',alarm:'carillon',garden:'potager '+pct(gear.growth),shutters:'fenêtres touchées '+Object.keys(gear.damage??{}).length+' / '+context.paneCount})[k]).join(' · '));
  }
  const available=Object.values(crafts).filter(recipe=>accessible(recipe,context));
  if(available.length){
    const section=el(panel,'details',null,'workshop');
    section.open=context.chair!=null||!!car||!!context.pane||!!expanded;
    const count=available.filter(r=>enough(r,items)).length;
    el(section,'summary',count===0?'Atelier · Composants manquants':
      count===1?'Atelier · 1 recette disponible':'Atelier · '+count+' recettes disponibles');
    el(section,'p','Utilise les composants du sac. Reste sur place pendant le travail. Bouger annule sans perte.','field-muted');
    if(context.chair!=null)el(section,'p','Répare cette chaise et rapproche-la du tapis pour mieux récupérer au repos.');
    else if(context.seat&&context.safe&&!base.gear.cot)el(section,'p','Chaise à proximité · repos amélioré.');
    for(const recipe of available){
      const line=el(section,'div',null,'field-recipe');
      const label=recipe.id==='shutters'&&base.gear.shutters?'Remplacer les planches des fenêtres':recipe.label;
      button(line,label+' · '+recipe.duration+' s',()=>context.start(recipe),undefined,!enough(recipe,items));
      for(const [id,count] of Object.entries(recipe.cost)){
        const have=items[id]??0;
        el(line,'small',GOODS[id]+' '+have+'/'+count,have<count?'missing':'');
      }
    }
  }
  panel.hidden=!panel.childElementCount;
}
