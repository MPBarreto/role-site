// Consumer website only. The app origin is explicit, the cookie remains
// HttpOnly on that origin, and CAPI receives no browser data without consent.
export const initialPreferenceMode = (savedMode,consumerV5) => ['necessary','basic','all'].includes(savedMode)?savedMode:consumerV5?'necessary':'all';
export const appOriginForSite = origin => origin==='https://matchie.club'?'https://app.matchie.club':origin==='https://staging-site.matchie.club'?'https://staging-app.matchie.club':null;
const clickFrom = search => {
  const value=new URLSearchParams(search).get('fbclid');
  return /^[A-Za-z0-9_-]{1,255}$/.test(value||'')?value:null;
};
export async function syncMeasurementPreference(mode,{origin,search,fetcher=fetch}){
  const app=appOriginForSite(origin);
  if(!app)return false;
  if(!['necessary','basic','all'].includes(mode))return false;
  const clickId=mode==='necessary'?null:clickFrom(search);
  try{
    const response=await fetcher(app+'/api/measurement-preference',{
      method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'save',version:5,mode,...(clickId?{clickId}:{})}),
      signal:AbortSignal.timeout(5000),
    });
    const result=response.ok?await response.json():null;
    return result?.state===mode;
  }catch{return false;}
}
export async function restoreMeasurementPreference(mode,{origin,search,fetcher=fetch}){
  const app=appOriginForSite(origin);
  if(!app||!['basic','all'].includes(mode))return false;
  try{
    const endpoint=app+'/api/measurement-preference';
    const post=async body=>{
      const r=await fetcher(endpoint,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
      return r.ok?await r.json():null;
    };
    const state=await post({action:'status'});
    if(!state||!['basic','all'].includes(state.state)||state.state!==mode)return false;
    // Only read a click after confirmed, current server-side receipt.
    const clickId=clickFrom(search);
    if(clickId)await post({action:'capture',clickId});
    return true;
  }catch{return false;}
}
// Preserve only first-party campaign classification on general app CTA, not
// checkout, deep links, social URLs, fbclid or personally identifying text.
export function campaignLink(href,origin,search){
  const app=appOriginForSite(origin);
  if(!app)return null;
  let link=new URL(href,origin);
  if(link.pathname!=='/'||link.search||link.hash)return null;
  // Old staging preview CTA pointed to .events; only general root CTA gets
  // the .club staging alias. Keep existing checkout/event URLs untouched.
  const oldStage=origin==='https://staging-site.matchie.club'&&link.origin==='https://staging-app.matchie.events';
  if(oldStage)link=new URL(app);
  if(link.origin!==app)return null;
  const p=new URLSearchParams(search);
  const source=p.get('utm_source')?.toLowerCase(),medium=p.get('utm_medium')?.toLowerCase();
  if(!['meta','facebook','instagram','google','qr','direct'].includes(source)||!['paid_social','paid_search','qr','organic','direct'].includes(medium))return oldStage?link.href:null;
  link.searchParams.set('utm_source',source);link.searchParams.set('utm_medium',medium);
  for(const [dest,sourceKeys] of Object.entries({campaign_id:['campaign_id','utm_campaign'],adset_id:['adset_id'],ad_id:['ad_id','utm_content']})){
    const value=sourceKeys.map(key=>p.get(key)).find(x=>/^[0-9]{1,32}$/.test(x||''));
    if(value)link.searchParams.set(dest,value);
  }
  return link.href;
}
