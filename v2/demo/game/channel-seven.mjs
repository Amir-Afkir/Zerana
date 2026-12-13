// The broadcasts and clues are fiction. An evacuation point can only be
// marked on a route already walked by this survivor. Never invent a POI.
import { canStore } from './fieldwork.mjs';
const chapters=[
  [4,'Antennes blanches','Les secours ont laissé des trousses dans les armoires. Garde de quoi traiter une morsure.','medicine','bandage'],
  [5,'Courroie usée','J’entends un démarreur à vide. Examine un coffre ou mets des pièces de côté.','parts','fuel'],
  [6,'Après la coupure','Les rues vont s’éteindre. Conserve une pile pour la veilleuse.','cells','parts'],
  [7,'La première vague','Les appels se rapprochent. Ferme les accès et garde une planche à portée.','wood','wood'],
  [8,'Trois coups brefs','Un poste répond avec trois coups brefs. Capte-le à ciel ouvert.','route','cells'],
  [9,'Ruban bleu','La flèche d’évacuation a disparu. Retrouve la fréquence sur un autre trajet.','route','cloth'],
  [10,'Le dernier départ','Le dernier convoi est parti. Le registre contient sa fréquence de secours.','route','medicine'],
  [11,'Une table pour deux','Une assiette intacte attend près du registre. Pense aux réserves de demain.','cannedFood','seeds'],
  [12,'Fuite au réservoir','Le château d’eau perd de la pression. Constitue une réserve.','water','parts'],
  [13,'Rideaux tirés','Une infirmière a laissé des instructions. Prépare de quoi panser les blessures.','bandage','cloth'],
  [14,'Fièvre','Des survivants malades réclament un traitement. Le donner te laisse exposé.','medicine','cells'],
  [15,'Isolation','Les nuits sont fraîches. Cherche des draps secs.','cloth','bandage'],
  [16,'Panne générale','Un tableau électrique a lâché. Mets une pile de côté avant le soir.','cells','parts'],
  [17,'La voie de service','Une dépanneuse bloquait le passage. Essaie de capter sa dernière position.','route','fuel'],
  [18,'Après la pluie','Récupère des semences pour les prochains jours.','seeds','water'],
  [19,'Une lumière fixe','Garde de quoi réparer une fenêtre. La lumière se voit de loin.','parts','wood'],
  [20,'Sans réponse','Une voix a coupé sa radio en plein appel. Écoute près d’un ancien passage.','route','bandage'],
  [21,'Le dossier gris','Les relevés parlent d’un lien entre la lumière et l’infection. Récupère la bande.','route','medicine'],
  [22,'Portes marquées','Une seconde vague est annoncée. Consolide les accès.','wood','parts'],
  [23,'En veille','Les équipes de nuit économisaient les piles en coupant les relais.','cells','cloth'],
  [24,'Bouteilles vides','La récupération de pluie devient précieuse. Vérifie ton stock.','water','seeds'],
  [25,'Détour','J’ai changé de fréquence. Reprends le signal loin des murs.','route','fuel'],
  [26,'Derniers litres','Garde du carburant pour le départ éventuel.','fuel','parts'],
  [27,'Main courante','Le registre cite une réserve médicale de secours. Prépare un pansement.','bandage','medicine'],
  [28,'Le bruit des pas','Ils sont nombreux. Double la garde cette nuit.','wood','cells'],
  [29,'Avant le choix','Vérifie la portée de l’émetteur. Demain on décide ensemble.','route','parts'],
];
export const chapter=day=>chapters.find(c=>c[0]===day);
export const emergencySupply=day=>chapter(day)?.[3];
const weatherEvents={6:'Panne de secteur',7:'Horde en approche',14:'Appel sanitaire',16:'Panne de secteur',
  20:'Appel interrompu',21:'Transmission médicale',22:'Horde en approche',24:'Orage annoncé',28:'Horde en approche'};
export const eventFor=day=>weatherEvents[day];
const valid=day=>Number.isSafeInteger(day)&&day>=4&&day<=29;
export function journal(s){
  return {
    done:[...new Set((Array.isArray(s?.done)?s.done:[]).filter(valid))],
    received:valid(s?.received)?s.received:0,
    outcome:['beacon','silence'].includes(s?.outcome)?s.outcome:undefined,
    aid:s?.aid===true,serviced:s?.serviced===true,
  };
}
export function ready(state,base,items,car){
  const c=chapter(state.day),j=state.journal;
  if(!c||!base||j.done.includes(state.day))return false;
  const need=c[3];
  if(need==='route')return j.received===state.day;
  if(state.day===5&&j.serviced)return true;
  if(state.day===6&&base.gear.lamp)return true;
  return !!(items[need]||base.stock[need]);
}
export function dispatch(state,base,items,car){
  if(!ready(state,base,items,car))return false;
  const [day,,,need,reward]=chapter(state.day);
  if(!canStore(base,reward,day===14?need:undefined))return false;
  if(day===14){
    const from=base.stock[need]?base.stock:items;
    if(!--from[need])delete from[need];
    state.journal.aid=true;
  }
  state.journal.done.push(day);
  base.stock[reward]=(base.stock[reward]??0)+1;
  state.target=undefined;
  return true;
}
export function decide(state,base,choice){
  if(!base||state.day<30||state.journal.outcome||!['beacon','silence'].includes(choice))return false;
  state.journal.outcome=choice;
  return true;
}
export const radioRange=day=>32+(day*13)%31;
export function listen(state,range,near){
  if(chapter(state.day)?.[3]!=='route'||state.journal.received===state.day)return false;
  if(!near&&range<radioRange(state.day))return false;
  state.journal.received=state.day;
  state.target=undefined;
  return true;
}
export function broadcast(state,base,items,local,names){
  const {day,journal:j}=state;
  if(day>=30){
    const title=j.outcome==='beacon'?'Le phare':j.outcome==='silence'?'Veille silencieuse':'La dernière fréquence';
    const voice=j.outcome?'Je reste sur le canal 7. On est toujours là.':'On peut maintenir le relais pour guider les secours ou couper les émissions pour éloigner la horde.';
    const objective=j.outcome==='beacon'?'Un colis quotidien arrive au refuge. Le signal attire davantage de rôdeurs.':
      j.outcome==='silence'?'Le quartier reste discret. Entretiens tes réserves et tes refuges.':
      'Décide du sort du relais dans le sac, près du tapis.';
    return {title,voice,objective};
  }
  const current=chapter(day);
  if(!current)return;
  const [,title,voice,need,reward]=current;
  const known=need==='route'?j.received===day:ready(state,base,items);
  if(day===10&&known){
    const voice=state.original?'La couverture bleue est abîmée, mais je lis encore la fréquence.':'J’ai reçu la copie du registre. La fréquence est lisible.';
    const objective=j.done.includes(day)?'Antidote en réserve. Prépare la prochaine nuit.':
      local?'Ouvre le sac près du tapis pour répondre à Nadir.':'Reviens au refuge pour répondre à Nadir.';
    return {title,voice,objective};
  }
  if(day===10&&!j.done.includes(day)&&state.centre){
    const place={school:'l’école',hospital:'l’hôpital',hotel:'l’hôtel',office:'l’immeuble de bureaux',pharmacy:'la pharmacie',market:'la boutique'}[state.centre.venue];
    return {title,voice:'Le dernier centre était à '+place+'. Le registre bleu est resté au rez-de-chaussée, là où tu as déjà fouillé.',
      objective:'Rejoins le losange bleu à '+place+'. Récupère le registre bleu ou demande une copie via le sac, à pied dehors à '+radioRange(day)+' m du refuge.'};
  }
  const objective=j.done.includes(day)?'Transmission envoyée · '+names[reward]+' en réserve. Prépare la prochaine nuit.':
    known?(local?'Ouvre le sac près du tapis pour répondre à Nadir.':'Reviens au refuge pour répondre à Nadir.'):
    need==='route'?(state.target?'Rejoins le repère bleu ou éloigne-toi de ':'Éloigne-toi de ')+radioRange(day)+' m du refuge.':
    day===5?'Révise une voiture ou rapporte des pièces. Fouille un coffre ou cherche le colis de secours.':
    day===6?'Installe la veilleuse ou rapporte des piles avant la panne.':
    'À rapporter · '+names[need]+(state.claimed===day?'. Fouille les bâtiments proches.':'. Un colis de secours est accessible à 18 m du refuge.');
  if(day===10&&!known&&!j.done.includes(day))return {title,voice:'Le centre ne répond plus. Une copie du registre passe en boucle sur le canal 7.',objective};
  return {title,voice,objective};
}
