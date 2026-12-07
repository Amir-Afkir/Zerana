import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardGeocode } from '../../demo/address/mapbox-geocoding.mjs';
import { AddressSearch } from '../../demo/address/search.mjs';
import { placeArcStreetArrival } from '../../demo/regional/sites/orleans/arrival.mjs';

const token = 'pk.fixture_token';
const result = (label,longitude,latitude,routable_points) => ({
  type:'Feature', geometry:{type:'Point',coordinates:[longitude,latitude]},
  properties:{name:label,full_address:label,coordinates:{longitude,latitude,routable_points}},
});
const payload = (...features) => new Response(JSON.stringify({type:'FeatureCollection',features}));

test('the Place d’Arc street pin leads to the pedestrian entrance',()=>{
  assert.deepEqual(placeArcStreetArrival(1.905494,47.907018),[1.905035,47.906345]);
  assert.deepEqual(placeArcStreetArrival(1.90551,47.90702),[1.905035,47.906345]);
  assert.equal(placeArcStreetArrival(1.905206,47.906832),undefined);
  assert.equal(placeArcStreetArrival(1.90424,47.907888),undefined);
});

test('forward search sends the explicit text once and returns bounded places with nearby arrivals',async()=>{
  let calls = 0;
  const query = '8 rue de l’Église, Semoy & alentours';
  const address = result('8 rue de l’Église, Semoy',1.95,47.93,[
    {name:'entrance',longitude:1.95001,latitude:47.92998},
    {name:'default',longitude:1.95,latitude:47.9301},
  ]);
  const far = result('Autre adresse',1.94,47.93,[{name:'default',longitude:1.94,latitude:47.939}]);
  const found = await forwardGeocode(query,token,{
    fetchImpl:async(url,options)=>{
      calls++;
      assert.equal(url.origin,'https://api.mapbox.com');
      assert.equal(url.pathname,'/search/geocode/v6/forward');
      assert.equal(url.searchParams.get('q'),query);
      assert.equal(url.searchParams.get('autocomplete'),'false');
      assert.equal(url.searchParams.get('permanent'),'false');
      assert.equal(url.searchParams.get('limit'),'5');
      assert.equal(url.searchParams.has('proximity'),false);
      assert.equal(options.cache,'no-store');
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      return payload(address,address,result('Pôle hors carte',0,89),far);
    },
  });
  assert.equal(calls,1);
  assert.deepEqual(found,[
    {latitude:47.93,longitude:1.95,label:'8 rue de l’Église, Semoy',arrival:{latitude:47.9301,longitude:1.95}},
    {latitude:47.93,longitude:1.94,label:'Autre adresse'},
  ]);
});

test('invalid inputs, credentials and canceled attempts never invoke the transport',async()=>{
  let calls=0;
  const fetchImpl=()=>{calls++;};
  await assert.rejects(forwardGeocode('Semoy; Paris',token,{fetchImpl}),{message:'ADDRESS_QUERY'});
  await assert.rejects(forwardGeocode('a '.repeat(21),token,{fetchImpl}),{message:'ADDRESS_QUERY'});
  await assert.rejects(forwardGeocode('Semoy','sk.invalid',{fetchImpl}),{message:'PUBLIC_MAPBOX_TOKEN_REQUIRED'});
  await assert.rejects(forwardGeocode('Semoy',token,{fetchImpl,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(calls,0);
});

test('auth, quota, malformed bodies and transport failures use sanitized status codes',async()=>{
  for (const [status,message] of [[403,'ADDRESS_AUTH'],[429,'ADDRESS_RATE_LIMIT'],[422,'ADDRESS_QUERY']]) {
    await assert.rejects(forwardGeocode('Semoy',token,
      {fetchImpl:async()=>new Response('private request detail',{status})}),{message});
  }
  await assert.rejects(forwardGeocode('Semoy',token,{fetchImpl:async()=>new Response('{}')}),{message:'ADDRESS_RESPONSE'});
  await assert.rejects(forwardGeocode('Semoy',token,
    {fetchImpl:async()=>new Response('x'.repeat(270_000))}),{message:'ADDRESS_RESPONSE'});
  await assert.rejects(forwardGeocode('Semoy',token,{fetchImpl:async()=>{throw Error(token);}}),{message:'ADDRESS_NETWORK'});
});

class Element extends EventTarget {
  constructor(ownerDocument,tagName='DIV') {
    super();
    this.ownerDocument=ownerDocument;this.tagName=tagName;this.children=[];
    this.attributes=new Map();this.classList={toggle(){}};
  }
  append(...children) {this.children.push(...children);}
  replaceChildren(...children) {this.children=children;}
  setAttribute(key,value) {this.attributes.set(key,value);}
  contains(element) {return this===element||this.children.some(child=>child.contains(element));}
  focus() {this.ownerDocument.activeElement=this;}
  closest(tag) {return this.tagName.toLowerCase()===tag?this:null;}
}

function searchControls() {
  const document={createElement:tag=>new Element(document,tag.toUpperCase())};
  document.body=document.createElement('body');
  const form=document.createElement('form'),input=document.createElement('input'),submit=document.createElement('button');
  const status=document.createElement('p'),results=document.createElement('ul');
  form.append(input,submit);
  input.focus();
  return {form,input,submit,status,results};
}

test('typing does not search, stale responses are canceled and results can be chosen by native buttons',async()=>{
  const controls=searchControls(), {form,input,submit,status,results}=controls;
  const requests = [], chosen = [];
  const search = new AddressSearch({...controls,getToken:()=>token,onSelect:value=>chosen.push(value),
    geocode:(q,key,{signal})=>new Promise(resolve=>requests.push({q,key,signal,resolve})),
  });
  input.value='Première saisie';
  input.dispatchEvent(new Event('input'));
  assert.equal(requests.length,0);
  const submitFirst=new Event('submit',{cancelable:true});
  form.dispatchEvent(submitFirst);
  assert.equal(submitFirst.defaultPrevented,true);
  assert.equal(submit.disabled,true);
  assert.equal(requests[0].q,'Première saisie');

  input.value='Semoy';
  input.dispatchEvent(new Event('input'));
  assert.equal(requests[0].signal.aborted,true);
  assert.equal(requests.length,1);
  form.dispatchEvent(new Event('submit',{cancelable:true}));
  const selected = {longitude:1.9,latitude:47.9,label:'Semoy'};
  requests[0].resolve([{...selected,label:'Ancienne recherche'}]);
  requests[1].resolve([{...selected,label:'Autre réponse'},selected]);
  await Promise.resolve();

  assert.equal(status.textContent,'2 résultats. Sélectionnez un lieu.');
  assert.equal(results.hidden,false);
  assert.equal(submit.disabled,false);
  const buttons=results.children.map(li=>li.children[0]);
  assert.equal(buttons[0].type,'button');
  assert.equal(input.ownerDocument.activeElement,buttons[0]);

  const arrow=new Event('keydown',{cancelable:true});
  Object.defineProperties(arrow,{key:{value:'ArrowDown'},target:{value:buttons[0]}});
  results.dispatchEvent(arrow);
  assert.equal(arrow.defaultPrevented,true);
  assert.equal(input.ownerDocument.activeElement,buttons[1]);

  const click=new Event('click');
  Object.defineProperty(click,'target',{value:buttons[1]});
  results.dispatchEvent(click);
  assert.deepEqual(chosen,[selected]);
  assert.equal(results.hidden,true);
  assert.equal(input.value,'Semoy');
  search.dispose();
  assert.equal(input.value,'');
});

test('the named Eiffel visit is available from search without a provider and street addresses keep their own destination',async()=>{
  const controls=searchControls(),chosen=[],requests=[];
  const search=new AddressSearch({...controls,getToken:()=>{requests.push('token');return token;},
    geocode:async q=>{requests.push(q);return [];},onSelect:r=>chosen.push(r)});
  for(const q of ['Paris · tour Eiffel','tour eiffeil','Eiffel Tower, Paris']){
    controls.input.value=q;await search.search();
    assert.equal(search.candidates.length,1);
    await search.choose(search.candidates[0]);
    assert.equal(chosen.at(-1).preset,'eiffel');
  }
  assert.deepEqual(requests,[]);
  controls.input.value='12 rue de la Tour Eiffel';
  await search.search();
  assert.deepEqual(requests,['token',controls.input.value]);
  search.dispose();
});

test('the Eiffel Tower postal address opens the monument at its Mapbox coordinates',async()=>{
  const controls=searchControls(),chosen=[];
  const search=new AddressSearch({...controls,getToken:()=>assert.fail('unexpected geocoder token'),
    geocode:async()=>assert.fail('unexpected geocoding'),onSelect:r=>chosen.push(r)});
  for(const address of ['5 avenue Anatole France, Champ de Mars, 75007 Paris','5 avenue Anatole France, 75007 Paris, France']){
    controls.input.value=address;
    await search.search();
    assert.equal(search.candidates.length,1);
    await search.choose(search.candidates[0]);
    assert.deepEqual(chosen.at(-1),{label:'Paris · Tour Eiffel',longitude:2.2945,latitude:48.8585});
  }
  search.dispose();
});
