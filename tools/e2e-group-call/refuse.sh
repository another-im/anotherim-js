#!/bin/bash
# refuse.sh: what vera (our web client) is told in two rooms mona makes for it: one not encrypted; one encrypted where a member may not join calls (Matrix's default).
# Both rooms are left by both at the end.
. "$(dirname "$0")/lib.sh"
hexjid() { printf '!%s%%%%mx.rtc4.test@matrix.rtc4.test' "$(printf %s "${1#!}" | od -An -v -tx1 | tr -d ' \n')"; }
for k in open rights; do
    [ $k = open ] && enc='[]' pl='{"events":{"org.matrix.msc3401.call.member":0,"org.matrix.msc3401.call":0}}' || { enc='[{"type":"m.room.encryption","state_key":"","content":{"algorithm":"m.megolm.v1.aes-sha2"}}]'; pl='{}'; }
    rid=$(pg mona js:"(async()=>(await mxMatrixClientPeg.get().createRoom({name:'b3g $k',preset:'private_chat',invite:['@vera:rtc4.test'],initial_state:$enc,power_level_content_override:$pl})).room_id)()" | sed 's/.*mona: //; s/"//g'); j=$(hexjid "$rid"); say "room $k: ${rid:0:12}…"
    sleep 4; pg vera js:"(async()=>{const a='vera@rtc4.test',w=__store().api.wire;__store().backend.request('bookmarks','item',{acc:a,jid:'$j',autojoin:1,name:'b3g $k'}).catch(()=>0);for(let i=0;i<40;i++){if(await w.muc.is_joined({acc:a,jid:'$j'}).catch(()=>0))return 'joined after '+i/2+' s';await new Promise(r=>setTimeout(r,500))}return 'NOT JOINED'})()"
    pg mona ejoin:"$rid"; sleep 4
    pg vera js:"(async()=>{const s=__store();const c=s.state.chats.find(c=>c.jid.toLowerCase().startsWith('$j'));s.openChat(c.jid);window.__toasts=[];if(!window.__heard){window.__heard=1;const t=s.ui.toast.bind(s.ui);s.ui.toast=(x,m)=>{window.__toasts.push(x);return t(x,m)}}await new Promise(r=>setTimeout(r,3500));const bar=__deep('aim-room-call-bar');const b=bar?.shadowRoot.querySelector('.join');const text=bar?.shadowRoot.textContent.trim().replace(/\\s+/g,' ');b?.click();await new Promise(r=>setTimeout(r,5000));return {bar:text,join:!!b,said:window.__toasts,encrypted:(await s.api.matrixState('vera@rtc4.test','$j')).encrypted}})()" shot:refuse-$k
    pg mona eleave; pg vera js:"(async()=>{__store().api.wire.muc.leave({acc:'vera@rtc4.test',jid:'$j'});__store().backend.request('bookmarks','remove',{acc:'vera@rtc4.test',jid:'$j'}).catch(()=>0);return 'left'})()"; pg mona js:"(async()=>{const c=mxMatrixClientPeg.get();await c.leave('$rid');await c.forget('$rid').catch(()=>0);return 'left'})()"
done
