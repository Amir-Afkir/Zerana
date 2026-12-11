import test from 'node:test';
import assert from 'node:assert/strict';
import { driveStep, forecastDriveSpeed, placeVehicle } from '../dist/runtime/vehicle-motion.js';
import { add, scale } from '../dist/physics/geometry.js';

const dt = 1 / 60;
const up = [0, 1, 0];
const parked = { body: 'hatchback', seed: 1, position: [0, 0, 0],
  right: [1, 0, 0], up, forward: [0, 0, 1] };
const ground = {
  raycast: origin => ({ distance: origin[1], normal: up }),
  move: ({ foot }, delta) => ({ position: add(foot, delta), limited: false }),
  hasSupport: () => true,
};

test('a stopped car forecasts the distance covered while accelerating in either gear', () => {
  const throttle={forward:1,right:0,jump:false};
  assert.equal(forecastDriveSpeed(0,throttle,6),11.25);
  assert.ok(Math.abs(forecastDriveSpeed(0,{...throttle,forward:-1},6)+4.479167)<1e-6);
  assert.equal(forecastDriveSpeed(8,{...throttle,forward:-1},6),8);
  assert.equal(forecastDriveSpeed(8,{...throttle,forward:0},6),8);
});

test('driving in reverse steers in the opposite direction and braking settles at zero', () => {
  const forward = driveStep(ground, parked, up, 4, { forward: 1, right: 1, jump: false }, dt);
  const reverse = driveStep(ground, parked, up, -4, { forward: -1, right: 1, jump: false }, dt);
  assert.ok(forward.pose.position[2] > 0 && reverse.pose.position[2] < 0);
  assert.ok(forward.pose.forward[0] < 0 && reverse.pose.forward[0] > 0);
  let state = forward;
  for (let i = 0; i < 60; i++) {
    state = driveStep(ground, state.pose, up, state.speed, { forward: 1, right: 0, jump: true }, dt);
  }
  assert.equal(state.speed, 0);
  assert.ok(state.pose.position[2] < 1);
});

test('a vehicle stops for an obstruction or unavailable terrain under an axle', () => {
  const input = { forward: 1, right: 0, jump: false };
  const obstacle = { ...ground, move: ({ foot }, delta) =>
    ({ position: add(foot, scale(delta, .05)), limited: false }) };
  assert.deepEqual(driveStep(obstacle, parked, up, 8, input, dt), { pose: parked, speed: 0, blocked: 'obstacle' });
  const cellEdge = { ...ground, raycast: origin => origin[2] < 1 ? ground.raycast(origin) : null,
    hasSupport: () => false };
  assert.deepEqual(driveStep(cellEdge, parked, up, 8, input, dt), { pose: parked, speed: 0, blocked: 'streaming' });
});

test('a summoned car settles on its wheels and requires a clear supported footprint',()=>{
  assert.deepEqual(placeVehicle(ground,{...parked,position:[0,.4,0]}),parked);
  assert.equal(placeVehicle({...ground,raycast:origin=>origin[2]>0?null:ground.raycast(origin)},parked),undefined);
  assert.equal(placeVehicle({...ground,hasSupport:()=>false},parked),undefined);
  assert.equal(placeVehicle({...ground,move:({foot})=>({position:foot,limited:true})},parked),undefined);
});
