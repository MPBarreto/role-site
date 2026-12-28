import test from 'node:test';
import assert from 'node:assert/strict';
import { appOriginForSite, campaignLink, syncMeasurementPreference, restoreMeasurementPreference } from './measurement-preference.js';
const origin='https://matchie.club';
test('exact same-site environment only, no B2B or preview cross-environment',()=>{
 assert.equal(appOriginForSite(origin),'https://app.matchie.club');
 assert.equal(appOriginForSite('https://staging-site.matchie.club'),'https://staging-app.matchie.club');
 assert.equal(appOriginForSite('https://matchie.club.example.invalid'),null);
 assert.equal(appOriginForSite('https://role-site.vercel.app'),null);
});
test('explicit grant only sends validated click to exact app origin; denial never sends click',async()=>{
 const calls=[];
 const fetcher=async (url,init)=>{calls.push({url,init});const b=JSON.parse(init.body);return Response.json({state:b.mode});};
 assert.equal(await syncMeasurementPreference('basic',{origin,search:'?fbclid=click-123&email=never',fetcher}),true);
 assert.equal(await syncMeasurementPreference('necessary',{origin,search:'?fbclid=click-123',fetcher}),true);
 assert.equal(calls[0].url,'https://app.matchie.club/api/measurement-preference');
 assert.equal(calls[0].init.credentials,'include');
 assert.deepEqual(JSON.parse(calls[0].init.body),{action:'save',version:5,mode:'basic',clickId:'click-123'});
 assert.deepEqual(JSON.parse(calls[1].init.body),{action:'save',version:5,mode:'necessary'});
});
test('unknown server receipt never captures click; known receipt captures only validated parameter',async()=>{
 const calls=[];
 const fetcher=async (_url,init)=>{calls.push(JSON.parse(init.body));return Response.json({state:'unknown'});};
 assert.equal(await restoreMeasurementPreference('all',{origin,search:'?fbclid=sensitive',fetcher}),false);
 assert.deepEqual(calls,[{action:'status'}]);
});
test('general CTA receives numeric campaign only, never click or sensitive deep-link query',()=>{
 assert.equal(campaignLink('https://app.matchie.club/',origin,'?utm_source=meta&utm_medium=paid_social&utm_campaign=123&ad_id=456&fbclid=never&name=never'),'https://app.matchie.club/?utm_source=meta&utm_medium=paid_social&campaign_id=123&ad_id=456');
 assert.equal(campaignLink('https://app.matchie.club/events/private',origin,'?utm_source=meta&utm_medium=paid_social'),null);
 assert.equal(campaignLink('https://app.matchie.club/?token=secret',origin,'?utm_source=meta&utm_medium=paid_social'),null);
});

import { initialPreferenceMode } from './measurement-preference.js';
test('fresh consumer v5 starts necessary; saved modes and producer v4 remain unchanged',()=>{
  assert.equal(initialPreferenceMode(undefined,true),'necessary');
  assert.equal(initialPreferenceMode(undefined,false),'all');
  for(const mode of ['necessary','basic','all'])for(const isV5 of [true,false])assert.equal(initialPreferenceMode(mode,isV5),mode);
});
