# lib.sh: sourced. Containers b3g-vera, b3g-mona, b3g-droid on the stand's network; the stand's own files are read, never written.
# STAND: the stand's folder. WORK: where the runs, the test pictures and tones and our certificate go.
K=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); STAND=${STAND:-/storage/claude-work/goal2027/stand}; WORK=${WORK:-/storage/claude-work/goal2027/app}; export STAND WORK; A=$WORK ST=$STAND/state
export CONTAINERS_STORAGE_CONF=${CONTAINERS_STORAGE_CONF:-/storage/claude-work/srv1224/podman2/storage.conf} # the stand's podman store
images() { local n; for n in browser droid; do podman image exists localhost/b3g/$n:kit || podman build -q -t localhost/b3g/$n:kit -f "$K/$n.Dockerfile" "$K" >/dev/null || return 1; done
    [ -e "$A/tls/web3.crt" ] || { mkdir -p "$A/tls"; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 400 -subj /CN=web3.rtc4.test -addext 'subjectAltName=DNS:web3.rtc4.test' -keyout "$A/tls/web3.key" -out "$A/tls/web3.crt" 2>/dev/null; chmod 644 "$A/tls/web3.key"; }; }
LIVE=$A/run/live; RUN=${RUN:-$LIVE}; mkdir -p "$RUN" "$LIVE" "$A/media" # LIVE: what the containers write; RUN: what is kept
room() { sed -n 's/^room //p' "$ST/room.txt"; }; jid() { sed -n 's/^jid //p' "$ST/room.txt" | tr A-Z a-z; }
mk() { # WHO: a browser's container
    podman container exists b3g-$1 && return 0
    podman run -d --name b3g-$1 --network rtc4_default --cpus 6 --memory 5g --shm-size 1g --init --cap-add NET_ADMIN -e XVFB=1 -e HOME=/root -e PULSE_SERVER=unix:/tmp/pulse.sock -e DISPLAY=:7 \
        -v "$K:/kit:ro" -v "$A/media:/media3:ro" -v "$LIVE:/run3" -v b3g-$1:/scratch -v "$ST/accounts.env:/accounts.env:ro" -v "$ST/pub/ca.crt:/ca.crt:ro" -v "$A/tls/web3.crt:/web3.crt:ro" \
        --entrypoint bash localhost/b3g/browser:kit /kit/entry.sh >/dev/null; for _ in $(seq 40); do podman exec b3g-$1 test -e /tmp/up && break; sleep .5; done; }
pg() { local w=$1; shift; podman exec -e WEB="${WEB-}" b3g-$w node /kit/page.mjs $w "$@"; }
sfu() { ( . $STAND/server/stand/lib.sh; sfu ); }
rec() { [ $1 = droid ] && { podman exec b3g-droid python3 /kit/emuaudio.py rec "$2" "/run3/$3.wav"; return; }; podman exec b3g-$1 timeout "$2" parec -d out.monitor --format=s16le --rate=48000 --channels=1 --file-format=wav "/run3/$3.wav"; true; }
mkweb() { # our released web image behind TLS, https://web3.rtc4.test:28443; WEBIMG another image, WEBDIR another build's folder in its place
    podman container exists b3g-web && return 0
    podman run -d --name b3g-web --network rtc4_default --network-alias web3.rtc4.test --memory 256m --tmpfs /tmp -v "$K/web3.nginx.conf:/etc/nginx/nginx.conf:ro" -v "$A/tls:/tls:ro" -v "$K/site.json:/site.json:ro" \
        ${WEBDIR:+-v "$WEBDIR:/usr/share/nginx/web:ro"} "${WEBIMG:-dev.another.im/another-im/anotherim-js-web:1.5.0-beta2}" >/dev/null; }
APK=${APK:-$(ls -t "$K"/../../dist/another-im-tauri-*-debug.apk 2>/dev/null | head -1)}
mkdroid() { podman container exists b3g-droid && return 0
    podman run -d --name b3g-droid --network rtc4_default --device /dev/kvm --cpus 8 --memory 9g --init --cap-add NET_ADMIN -e XVFB=1 -e PULSE_SERVER=unix:/tmp/pulse.sock ${CAMERA:+-e CAMERA="$CAMERA"} \
        -v "$APK:/app.apk:ro" -v $K/../android-device:/dev-tools:ro -v "$K:/kit:ro" -v "$A/media:/media3:ro" -v "$LIVE:/run3" \
        -v "$ST/pub/ca.crt:/ca.crt:ro" -v "$ST/accounts.env:/accounts.env:ro" --entrypoint bash localhost/b3g/droid:kit /kit/entry.sh >/dev/null; for _ in $(seq 40); do podman exec b3g-droid test -e /tmp/up && break; sleep .5; done; }
dr() { podman exec b3g-droid bash /kit/droid.sh "$@"; }
S="document.querySelector('aim-app-shell').store"
ours() { [ $1 = bob ] && { shift; dr js "$*"; return; }; local w=$1; shift; pg $w js:"$*"; }   # an expression in our client's page
gjoin() { ours $1 "(async()=>{try{await $S.api.wire.groupcall.join({acc:'$1@rtc4.test',jid:'$(jid)',video:${2:-true}});return 'asked'}catch(e){return String(e.message||e)}})()"; }
gleave() { ours $1 "(async()=>{try{await $S.api.wire.groupcall.leave({acc:'$1@rtc4.test',jid:'$(jid)'});return 'asked'}catch(e){return String(e.message||e)}})()"; }
rejoin() { # WHO: out of the room and in again, by the client's own hand: after a replaced session the gateway has forgotten it, and the client does not know
    ours $1 "(async()=>{await $S.api.wire.muc.leave({acc:'$1@rtc4.test',jid:'$(jid)'});for(let i=0;i<20;i++){await new Promise(r=>setTimeout(r,500));const j=await $S.api.wire.muc.is_joined({acc:'$1@rtc4.test',jid:'$(jid)'}).catch(()=>0);if(!j)return 'left'}return 'STILL IN'})()"; sleep 2; member $1 again; }
member() { # WHO: ours is in the room, invited again by mona if the gateway took them out (a replaced session does that)
    local r; r=$(pg mona js:"(async()=>{const c=mxMatrixClientPeg.get(),r=c.getRoom('$(room)'),m=r.getMember('@$1:rtc4.test')?.membership;if(m==='join'&&!'${2:-}')return 'in';if(m!=='invite'&&m!=='join')await c.invite('$(room)','@$1:rtc4.test');return 'invited'})()"); case $r in *'"in"'*) return 0;; esac; echo "$r: $1"; sleep 2
    ours $1 "(async()=>{const a='$1@rtc4.test',w=$S.api.wire;await w.muc.join({acc:a,jid:'$(jid)',nick:'$1'}).catch(e=>e);for(let i=0;i<40;i++){const r=await w.muc.is_joined({acc:a,jid:'$(jid)'}).catch(()=>0);if(r===true||r==1)return 'joined';await new Promise(r=>setTimeout(r,500))}return 'NOT JOINED'})()"; }
see() { # RECEIVER: four pictures of its window and what each tile shows, to $RUN/see-R.txt
    local r=$1 i; if [ $r = bob ]; then
        dr js "$(cat $K/tiles.js)" > $LIVE/tiles-bob.json; dr shot see-bob 4 0.9; local dy; dy=$(dr adb shell dumpsys window | tr -d '\r' | sed -n 's/.*type=statusBars.*frame=\[0,0\]\[[0-9]*,\([0-9]*\)\].*/\1/p' | head -1)
        podman exec b3g-droid python3 /kit/look.py /run3/tiles-bob.json ${dy:-128} /run3/see-bob-{0,1,2,3}.png > $LIVE/see-bob.txt
    else pg $r js:"$(cat $K/tiles.js)" | sed 's/^[^:]*:[^:]*:[^:]*: //' > $LIVE/tiles-$r.json; pg $r shot:see-$r-0 sleep:0.6 shot:see-$r-1 sleep:0.6 shot:see-$r-2 sleep:0.6 shot:see-$r-3 >/dev/null
        podman exec b3g-$r python3 /kit/look.py /run3/tiles-$r.json 0 /run3/see-$r-{0,1,2,3}.png > $LIVE/see-$r.txt; fi; cat $LIVE/see-$r.txt; }
calm() { # WHO: the first questions of a fresh app answered, so that they stand over no picture
    ours $1 "(async()=>{const all=(r,o=[])=>{o.push(...r.querySelectorAll('button,[role=button],a'));for(const e of r.querySelectorAll('*'))if(e.shadowRoot)all(e.shadowRoot,o);return o};const did=[];let quiet=0;
      for(let i=0;i<30&&quiet<5;i++){let b;for(const w of ['Yes','Later','Not now','Cancel','Don\\'t use database encryption']){b=all(document).find(b=>b.getClientRects().length&&b.textContent.trim()===w);if(b)break}if(b){did.push(b.textContent.trim());b.click();quiet=0}else quiet++;await new Promise(r=>setTimeout(r,700))}return did.join(', ')||'nothing asked'})()"; }
pulse() { podman exec b3g-droid sh -c 'kill -0 $(cat /tmp/tone.pid 2>/dev/null) 2>/dev/null' || { podman exec -d b3g-droid bash /kit/droid.sh pulse >/dev/null; sleep 5; }; } # only while something is measured: each switch of the
hush() { podman exec b3g-droid sh -c 'kill $(cat /tmp/tone.pid 2>/dev/null) 2>/dev/null; rm -f /tmp/tone.pid'; dr adb shell cmd sensor_privacy enable 0 microphone; } # microphone is work for the emulator's sound card, which hangs the sooner. In between Android's microphone is off, so that the noise suppression does not learn the tone
say() { echo "$(date +%T) $*"; }
warm() { # WHO, on tap; the way in by the app's own buttons: the room opened, Join in its bar, then Camera. Prints which way it went.
    ours $1 "(async()=>{const s=$S,acc='$1@rtc4.test',all=(q,r=document,o=[])=>{o.push(...r.querySelectorAll(q));for(const e of r.querySelectorAll('*'))if(e.shadowRoot)all(q,e.shadowRoot,o);return o},nap=(m)=>new Promise(r=>setTimeout(r,m)),
      until=async(f,n)=>{for(let i=0;i<n*4;i++){const v=f();if(v)return v;await nap(250)}return null};
      const c=s.state.chats.find(c=>c.jid.toLowerCase().startsWith('$(jid)'));if(!c)return 'no such room in the list';if(s.state.openChat!==c.jid){s.openChat(c.jid);await nap(1500)}
      const b=await until(()=>all('aim-room-call-bar').map(e=>e.shadowRoot.querySelector('.join')).find(Boolean),12);if(!b)return 'NO BAR';b.click();
      if(!await until(()=>all('aim-call-tile').length,20))return 'NO CALL SCREEN';
      const cam=await until(()=>all('.cbtn').find(e=>/^Camera/.test(e.textContent.trim())&&e.getClientRects().length),20);if(!cam)return 'NO CAMERA BUTTON';await nap(3000);cam.click();return 'by the bar, camera by its button'})()"; }
press() { # WHO LABEL: a button of the call's screen
    ours $1 "(()=>{const all=(q,r=document,o=[])=>{o.push(...r.querySelectorAll(q));for(const e of r.querySelectorAll('*'))if(e.shadowRoot)all(q,e.shadowRoot,o);return o};const b=all('.cbtn').find(e=>e.textContent.trim().startsWith('$2')&&e.getClientRects().length);if(!b)return 'NO BUTTON $2';b.click();return 'pressed $2'})()"; }
enter() { # WHO: into the call that is on; ours by the bar, or (a build without it) by the API, which is said
    if [ $1 = mona ]; then pg mona ejoin:"$(room)"; return; fi
    local r; r=$(warm $1); case $r in *'by the bar'*) say "$1 joined by the bar's Join; Camera by its button";; *) say "$1: $r; joined by the API"; gjoin $1 >/dev/null;; esac; }
begin() { # WHO: begins the call. Ours has no button for it: by the API
    if [ $1 = mona ]; then pg mona ejoin:"$(room)"; else ours $1 "(async()=>{try{await $S.api.wire.groupcall.start({acc:'$1@rtc4.test',chat:$S.state.chats.find(c=>c.jid.toLowerCase().startsWith('$(jid)')).jid,video:true});return 'begun by the API'}catch(e){return String(e.message||e)}})()"; fi; }
quit() { if [ $1 = mona ]; then pg mona eleave; else press $1 Leave >/dev/null; sleep 1; gleave $1 >/dev/null; fi; }
ver() { ours $1 "(async()=>(await $S.backend.request('library','version',{})).version)()" | sed 's/.*vera: //' | tr -d '"'; }
verify_mona() { # a new device of mona's is confirmed by emoji with the stand's own mona browser, or stands alone when the wall does not come up
    pg mona js:"[...document.querySelectorAll('button,[role=button]')].some(e=>/Use another device/.test(e.innerText))" | grep -q true || { pg mona js:"(()=>{[...document.querySelectorAll('button')].filter(b=>/^(Not now|Dismiss|Later|Ok)$/.test(b.innerText)).forEach(b=>b.click());return 1})()" >/dev/null; return 0; }
    ( . $STAND/server/stand/lib.sh; el mona js:1 >/dev/null 2>&1 || el mona up ); bash "$K/verify.sh" >/dev/null
    local el2="$STAND/server/stand/lib.sh" k; k() { pg mona js:"(()=>{const b=[...document.querySelectorAll('button,[role=button]')].find(e=>$1.test(e.innerText.trim()));b?.click();return !!b})()"; }
    k '/^Use another device/' >/dev/null; sleep 6; k '/^Start$/' >/dev/null; sleep 5
    local mine theirs; mine=$(pg mona js:"[...document.querySelectorAll('[class*=sas],[class*=Sas],[class*=emoji]')].map(e=>e.innerText).join(' ')"); theirs=$( . $el2; el mona js:"window.__b3sas?.sas?.emoji?.map(e=>e[1])" )
    local e ok=1; for e in $(echo "$theirs" | grep -o '"[^"]*"' | tr -d '"' | tr ' ' '_'); do case $mine in *"${e//_/ }"*) ;; *) ok=0;; esac; done
    [ $ok = 1 ] && [ -n "$theirs" ] || { say "mona's emoji do not agree: not confirmed"; return 1; }
    k '/^They match$/' >/dev/null; ( . $el2; el mona js:"(window.__b3sas.confirm(),1)" >/dev/null ); sleep 6; k '/^Got it$/' >/dev/null; say "mona's new device confirmed by emoji"; }
micpower() { dr adb shell dumpsys media.audio_flinger | tr -d '\r' | awk '/type 3 \(RECORD\)/{r=1} r&&/Signal power history/{f=1;next} f&&/[0-9]:/{l=$0; n=split(l, a, " "); if (n > 9) k=l} f&&/^ *$/{exit} END{print (k != "" ? k : l)}' | sed 's/^.*[0-9]: *\[* *//; s/  */ /g' | cut -c1-80; } # Android's own record of the sound that came in for the app
