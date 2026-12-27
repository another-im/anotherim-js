#!/bin/bash
# verify.sh: mona's new device here is verified by emoji with the stand's mona (its browser container)
. "$(dirname "$0")/lib.sh"
el() { ( . $STAND/server/stand/lib.sh; el "$@" ); }
el mona js:"(()=>{const c=window.mxMatrixClientPeg.get().getCrypto(); if(!window.__b3){window.__b3=1; window.__b3log=[]; window.mxMatrixClientPeg.get().on('crypto.verificationRequestReceived',async(r)=>{try{window.__b3log.push('request '+r.phase); if(r.phase===2)await r.accept().catch(e=>window.__b3log.push(String(e))); const go=async()=>{const v=r.verifier; if(v&&!window.__b3v){window.__b3v=v; window.__b3log.push('verifier'); v.on('show_sas',(s)=>{window.__b3sas=s; window.__b3log.push('sas')}); v.verify().then(()=>window.__b3log.push('done'),(e)=>window.__b3log.push('fail '+e)); } }; r.on('change',go); go();}catch(e){window.__b3log.push(String(e))}})} return 'listening'})()"
