// Optional server-to-server bridge. No provider account is created and no email is sent at startup.
export function emailDeliveryFromEnv(){
 const url=process.env.EMAIL_DELIVERY_URL,token=process.env.EMAIL_DELIVERY_TOKEN;if(!url||!token)return undefined;
 if(new URL(url).protocol!=='https:')throw Error('EMAIL_DELIVERY_URL must use HTTPS');
 return async message=>{const r=await fetch(url,{method:'POST',redirect:'error',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(message),signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Email bridge rejected delivery');};
}
