(function(){const t=document.createElement("link").relList;if(t&&t.supports&&t.supports("modulepreload"))return;for(const s of document.querySelectorAll('link[rel="modulepreload"]'))n(s);new MutationObserver(s=>{for(const c of s)if(c.type==="childList")for(const g of c.addedNodes)g.tagName==="LINK"&&g.rel==="modulepreload"&&n(g)}).observe(document,{childList:!0,subtree:!0});function a(s){const c={};return s.integrity&&(c.integrity=s.integrity),s.referrerPolicy&&(c.referrerPolicy=s.referrerPolicy),s.crossOrigin==="use-credentials"?c.credentials="include":s.crossOrigin==="anonymous"?c.credentials="omit":c.credentials="same-origin",c}function n(s){if(s.ep)return;s.ep=!0;const c=a(s);fetch(s.href,c)}})();const qe=Object.freeze({petName:"Mochi",statusLine:"Resting near the browser edge, ready for the next ritual check-in.",loopMode:"Companion seed state",lastCheckIn:"2026-04-10 03:30",adapterLabel:"Seed state adapter",loopHint:"A shipped seed state is active until the live companion endpoint publishes richer state.",mood:{label:"Curious",note:"Ready to nudge the next companion interaction with a calm status pulse."},memoryTitle:"Short-term memory",memorySummary:"Keeps the latest ritual cues nearby so the companion can feel consistent while running on a shipped seed state.",vitals:[{label:"Energy",value:"76%"},{label:"Hunger",value:"Snack soon"},{label:"Bond",value:"Growing"},{label:"Focus",value:"Watching queue"}],recentSignals:["Last pat received 2 minutes ago.","Quiet window open for another 18 minutes.","Next nudge stays on the seed state until the live endpoint is available."],recentInteractions:[{kind:"pat",title:"Pat interaction",detail:"A calm pat kept Mochi settled on the browser ledge.",timestamp:"2026-04-10T03:28:00.000Z",source:"Seed state adapter"},{kind:"signal",title:"Status pulse",detail:"The local adapter emitted a lightweight keep-alive signal.",timestamp:"2026-04-10T03:30:00.000Z",source:"Seed state adapter"}]});function je(e){return JSON.parse(JSON.stringify(e))}function le(e=qe){return{async getCompanionState(){return await Promise.resolve(),je(e)}}}const Re=1e4,He=new Set([404,405,501]);function ve(e,t){if(typeof AbortController!="function")return{signal:t,cleanup(){},isTimedOut:()=>!1};const a=new AbortController;let n=!1;const s=()=>{a.abort(t==null?void 0:t.reason)};t&&(t.aborted?a.abort(t.reason):t.addEventListener("abort",s,{once:!0}));const c=Number.isFinite(e)&&e>0?setTimeout(()=>{n=!0,a.abort(new Error("companion_request_timeout"))},e):null;return{signal:a.signal,isTimedOut:()=>n,cleanup(){c!==null&&clearTimeout(c),t&&t.removeEventListener("abort",s)}}}function Ke(e){var a,n;const t=(e==null?void 0:e.backendStatus)??((a=e==null?void 0:e.companion)==null?void 0:a.backendStatus);if(typeof t=="string"){const s=t.trim().toLowerCase();if(s&&s!=="live")return s}if(t&&typeof t=="object"){if(typeof t.status=="string"){const s=t.status.trim().toLowerCase();if(s&&s!=="live")return s}if(t.degraded===!0)return"degraded"}return(e==null?void 0:e.degraded)===!0||((n=e==null?void 0:e.companion)==null?void 0:n.degraded)===!0||(e==null?void 0:e.dataSource)==="local-fallback"||String((e==null?void 0:e.loopMode)??"").toLowerCase().includes("degraded")||String((e==null?void 0:e.adapterLabel)??"").toLowerCase().includes("degraded")?"degraded":null}function ye(e,t){const a=Ke(e);if(!a)return e;const n=e==null?void 0:e.backendStatus,s=n&&typeof n=="object"?n:{};return{...e,degraded:!0,backendStatus:{source:"backend",endpoint:t,retryable:!0,...s,status:a,degraded:!0,reason:s.reason||(typeof n=="string"?n:null)||`backend_${a}`}}}async function We(e){try{return await e.getCompanionState()}catch{return le().getCompanionState()}}function Ue(e,{reason:t,endpoint:a,legacyEndpoint:n}){const s=String(t||"backend_unavailable").trim()||"backend_unavailable",c=[a,n].filter(Boolean);return{...e,loopMode:"Degraded backend snapshot",adapterLabel:"Degraded backend snapshot",loopHint:"Backend companion state is unavailable. This labeled degraded snapshot keeps the surface explorable, but it is not live backend data.",recentSignals:[`Backend sync failed: ${s}.`,"Retry after the companion backend recovers to restore live state.",...Array.isArray(e==null?void 0:e.recentSignals)?e.recentSignals:[]],recentInteractions:[{kind:"fallback",title:"Degraded backend snapshot",detail:`The backend companion state could not be loaded from ${c.join(" -> ")||a}. Showing a degraded backend snapshot instead.`,timestamp:new Date().toISOString(),source:"Backend degraded"},...(Array.isArray(e==null?void 0:e.recentInteractions)?e.recentInteractions:[]).map(g=>({...g,source:`${(g==null?void 0:g.source)||"Seed state adapter"} · degraded snapshot`}))],degraded:!0,dataSource:"local-fallback",backendStatus:{status:"degraded",degraded:!0,source:"backend",reason:s,endpoint:a,legacyEndpoint:n||null,retryable:!0}}}function Se(e){var t,a;try{return((a=(t=globalThis.sessionStorage)==null?void 0:t.getItem(e))==null?void 0:a.trim())||""}catch{return""}}function Ge(){return String(globalThis.__ADMIN_SESSION_TOKEN__||Se("admin_session_token")).trim()}function Ve(){return String(globalThis.__ADMIN_API_KEY__||Se("admin_api_key")).trim()}function Ye(){const e={Accept:"application/json","Content-Type":"application/json"},t=Ge(),a=Ve();return t&&(e["x-admin-session"]=t),a&&(e["x-api-key"]=a),e}function Je({endpoint:e="/companion/state-v2",legacyEndpoint:t="/companion/state",actionEndpoint:a="/companion/actions",timeoutMs:n=Re,fetchImpl:s=(g=>(g=globalThis.fetch)==null?void 0:g.bind(globalThis))(),fallback:c=le()}={}){return{async getCompanionState({signal:u}={}){if(typeof s!="function")return c.getCompanionState();let h=!1;const f=ve(n,u);try{const p=await s(e,{credentials:"same-origin",signal:f.signal,headers:{Accept:"application/json"}});if(!p.ok&&t&&He.has(p.status)){h=!0;const d=await s(t,{credentials:"same-origin",signal:f.signal,headers:{Accept:"application/json"}});if(!d.ok)throw new Error(`companion_state_${d.status}`);const _=await d.json();if(!_||typeof _!="object")throw new Error("companion_state_invalid");return ye(_,t)}if(!p.ok)throw new Error(`companion_state_${p.status}`);const b=await p.json();if(!b||typeof b!="object")throw new Error("companion_state_invalid");return ye(b,e)}catch(p){if(u!=null&&u.aborted&&!f.isTimedOut())throw p;const b=f.isTimedOut()?"companion_request_timeout":p instanceof Error?p.message:"backend_unavailable",d=await We(c);return Ue(d,{reason:b,endpoint:e,legacyEndpoint:h?t:null})}finally{f.cleanup()}},async performAction(u,h,{signal:f}={}){if(typeof s!="function")return{ok:!1,fallback:!0};const p=ve(n,f);try{const b=await s(a,{method:"POST",credentials:"same-origin",signal:p.signal,headers:Ye(),body:JSON.stringify({action:u,note:h})});if(!b.ok)throw new Error(`companion_action_${b.status}`);return await b.json()}catch(b){throw p.isTimedOut()?new Error("companion_request_timeout"):b}finally{p.cleanup()}}}}function i(e){return String(e).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;")}function G(e){return`${e.toISOString().slice(0,16).replace("T"," ")} UTC`}function se(e,t,a,n){const s=Math.max(1,Math.round(Math.abs(e)/t)),c=s===1?a:n;return e>=0?`${s} ${c} ago`:`in ${s} ${c}`}function Xe(e){const t=String(e??"").trim();if(!t||t.toLowerCase()==="pending")return{label:t||"Pending",exact:"",machine:""};const a=new Date(t);if(Number.isNaN(a.getTime()))return{label:t,exact:"",machine:""};const n=Math.round((Date.now()-a.getTime())/1e3),s=Math.abs(n);return s<45?{label:n>=0?"just now":"in moments",exact:G(a),machine:a.toISOString()}:s<3600?{label:se(n,60,"min","mins"),exact:G(a),machine:a.toISOString()}:s<3600*24?{label:se(n,3600,"hour","hours"),exact:G(a),machine:a.toISOString()}:s<3600*24*7?{label:se(n,3600*24,"day","days"),exact:G(a),machine:a.toISOString()}:{label:G(a),exact:G(a),machine:a.toISOString()}}const Qe=[{kind:"signal",title:"Companion signal pending",detail:"No structured interaction timeline is available yet.",timestamp:"Pending",source:"Seed state adapter"}],X=["all","pat","feed","wake","signal","fallback"],J=["pat","feed","wake"];function $e(e){return{key:String(e+1),label:`Alt+${e+1}`}}function Ze(e){const t=String(e??"").trim().toLowerCase();return t==="pat"||t==="feed"||t==="wake"||t==="signal"?t:t==="fallback"?"fallback":"signal"}function ze(e){const t=String((e==null?void 0:e.source)??"").trim().toLowerCase(),a=String((e==null?void 0:e.title)??"").trim().toLowerCase();return t.includes("fallback")||a.includes("fallback")||t.includes("degraded")||a.includes("degraded")?"fallback":a.includes("pat")?"pat":a.includes("feed")?"feed":a.includes("wake")?"wake":"signal"}function k(e){return e==="all"?"All":e==="pat"?"Pat":e==="feed"?"Feed":e==="wake"?"Wake":e==="fallback"?"Degraded":"Signal"}function E(e){const t=String(e??"").trim().toLowerCase();return X.includes(t)?t:"all"}function Q(e){return J.includes(E(e))}function et(e){const t=E(e);return t==="pat"?{label:"Pat note",placeholder:"Optional note for the next pat.",hint:"Describe the comfort, bond, or calming signal you want the timeline to capture. Press Ctrl+Enter to send."}:t==="feed"?{label:"Feed note",placeholder:"Optional note for the next feed.",hint:"Add snack, refill, or appetite context so the feed entry reads clearly later. Press Ctrl+Enter to send."}:t==="wake"?{label:"Wake note",placeholder:"Optional note for the next wake.",hint:"Explain the nudge or prompt that should bring the companion back into motion. Press Ctrl+Enter to send."}:{label:"Interaction note",placeholder:"Optional note for the next pat, feed, or wake.",hint:"Optional context travels into the companion timeline."}}function tt(e){const t=E(e);return Q(t)?null:t==="signal"?{message:"Signal entries are read-only snapshots. Pick Pat, Feed, or Wake to focus the composer on a writable action.",shortcuts:J}:t==="fallback"?{message:"Degraded-state entries describe backend recovery only. Switch to Pat, Feed, or Wake before drafting the next note.",shortcuts:J}:{message:"Notes publish through Pat, Feed, or Wake actions. Pick one to focus the composer before writing.",shortcuts:J}}function nt(e){const t=E(e);return t==="signal"?"Signal entries are read-only. Pick Pat, Feed, or Wake before sending.":t==="fallback"?"Degraded-state entries are read-only. Pick Pat, Feed, or Wake before sending.":"Pick Pat, Feed, or Wake before sending a note."}function Ae(e){const t=E(e);return t==="pat"?{label:"Suggested pat notes",templates:["Soft pat settled Mochi into a calmer loop.","Bond signal ticked upward after a gentle tap.","Comfort pass landed right on time for the next check-in."]}:t==="feed"?{label:"Suggested feed notes",templates:["Refilled snack tray and appetite stabilized.","Quick bite restored energy before the next loop window.","Treat drop landed cleanly and hunger signal eased."]}:t==="wake"?{label:"Suggested wake notes",templates:["Bright nudge reopened the interaction window.","Wake pulse brought Mochi back into active mode.","Gentle prompt resumed the browser buddy loop."]}:null}function at(e,t,a){const n=E(e),s=String(t??"").trim();return a?{label:"Template waiting",detail:"Choose Replace, Append, or Cancel to resolve the current draft.",tone:"pending"}:s?Q(n)?{label:`${k(n)} draft ready`,detail:`Will publish with the next ${k(n).toLowerCase()} action.`,tone:"ready"}:{label:"Draft waiting",detail:"Pick Pat, Feed, or Wake to send this note.",tone:"pending"}:Q(n)?{label:`${k(n)} draft empty`,detail:"Type a note or pick a template to stage the next action.",tone:"idle"}:{label:"Composer idle",detail:"Select Pat, Feed, or Wake to focus the draft composer.",tone:"idle"}}function ot(){return`
    <ul class="shortcut-help-list">
      ${X.map((t,a)=>`
      <li class="shortcut-help-item">
        <span class="shortcut-help-key">${i($e(a).label)}</span>
        <span>${i(`Switch timeline to ${k(t)}.`)}</span>
      </li>
    `).join("")}
      <li class="shortcut-help-item">
        <span class="shortcut-help-key">Ctrl+Enter</span>
        <span>Send the selected Pat, Feed, or Wake action.</span>
      </li>
      <li class="shortcut-help-item">
        <span class="shortcut-help-key">Cmd+Enter</span>
        <span>Send the selected action on macOS.</span>
      </li>
      <li class="shortcut-help-item">
        <span class="shortcut-help-key">?</span>
        <span>Toggle this shortcut help card.</span>
      </li>
      <li class="shortcut-help-item">
        <span class="shortcut-help-key">Esc</span>
        <span>Dismiss template merge prompts or close the shortcut card.</span>
      </li>
    </ul>
  `}const st=160;function it(e,t){const a=!!t,n=[e.composerTemplates,e.composerTemplateActions,e.composerGuide];for(const s of n)s&&s.querySelectorAll('[data-role="composer-template"], [data-role="template-merge-action"], [data-role="composer-shortcut"]').forEach(c=>{c.disabled=a})}function rt(e){const{refs:t,selectedTimelineFilter:a,pendingTemplateValue:n,isBusy:s=!1,shouldRebuild:c,clearPendingTemplateAction:g,applyTemplateToDraft:u,setTimelineFilter:h,announce:f}=e,{actionNote:p,actionNoteLabel:b,actionNoteHint:d,actionNoteStatus:_,actionNoteStatusLabel:O,actionNoteStatusDetail:R,actionNoteClear:K,composerTemplates:P,composerTemplateActions:A,composerGuide:B}=t,l=et(a),V=at(a,p==null?void 0:p.value,n),q=Ae(a),L=tt(a),N=!!(p!=null&&p.value.trim())||!!n;if(b&&(b.textContent=l.label),p&&(p.placeholder=l.placeholder,p.setAttribute("data-composer-kind",E(a))),d&&(d.textContent=l.hint),_&&_.setAttribute("data-status-tone",V.tone),O&&(O.textContent=V.label),R&&(R.textContent=V.detail),K&&(K.disabled=s||!N),!c){it(t,s);return}const S=s?" disabled":"";P&&(q?(P.hidden=!1,P.innerHTML=`
          <p class="composer-templates-label">${i(q.label)}</p>
          <div class="composer-template-list">
            ${q.templates.map(y=>`
                  <button
                    class="composer-template"
                    type="button"
                    data-role="composer-template"
                    data-template-value="${i(y)}"${S}
                  >${i(y)}</button>
                `).join("")}
          </div>
        `,[...P.querySelectorAll('[data-role="composer-template"]')].forEach(y=>{y.disabled=!!s,y.addEventListener("click",()=>{var w,$;if(p){const x=(y.getAttribute("data-template-value")??"").slice(0,st),I=p.value.trim();if(I&&I!==x){e.setPendingTemplateValue(x),e.syncComposerContext(),(w=e.syncLinkedActionButtons)==null||w.call(e),($=A==null?void 0:A.querySelector('[data-merge-mode="replace"]'))==null||$.focus(),f("Template selected. Choose Replace, Append, or Cancel.");return}p.value=x,p.focus(),g(),e.syncComposerContext(),f(`${k(a)} template inserted into draft.`)}})})):(P.innerHTML="",P.hidden=!0)),A&&(!n||!q?(A.innerHTML="",A.hidden=!0):(A.hidden=!1,A.innerHTML=`
          <p class="composer-template-actions-copy">
            Keep the current draft, append the suggestion, or replace it with:
            <span class="composer-template-preview">${i(n)}</span>
          </p>
          <p class="composer-template-actions-hint">Press Esc to cancel this merge.</p>
          <div class="composer-template-action-row">
            <button class="composer-template-action" type="button" data-role="template-merge-action" data-merge-mode="replace"${S}>
              Replace
            </button>
            <button class="composer-template-action" type="button" data-role="template-merge-action" data-merge-mode="append"${S}>
              Append
            </button>
            <button class="composer-template-action is-ghost" type="button" data-role="template-merge-action" data-merge-mode="cancel"${S}>
              Cancel
            </button>
          </div>
        `,[...A.querySelectorAll('[data-role="template-merge-action"]')].forEach(y=>{y.disabled=!!s,y.addEventListener("click",()=>{var $;const w=y.getAttribute("data-merge-mode");if(w==="replace"||w==="append"){u(w);return}g(),e.syncComposerContext(),($=e.syncLinkedActionButtons)==null||$.call(e),f("Template merge cancelled.")})}))),B&&(L?(B.hidden=!1,B.innerHTML=`
          <p class="composer-guide-copy">${i(L.message)}</p>
          <div class="composer-shortcuts">
            ${L.shortcuts.map(y=>`
                  <button
                    class="composer-shortcut"
                    type="button"
                    data-role="composer-shortcut"
                    data-shortcut-kind="${i(y)}"${S}
                  >${i(k(y))}</button>
                `).join("")}
          </div>
        `,[...B.querySelectorAll('[data-role="composer-shortcut"]')].forEach(y=>{y.disabled=!!s,y.addEventListener("click",()=>{const w=E(y.getAttribute("data-shortcut-kind"));h(w,{announcement:`Timeline filter set to ${k(w)}.`}),p==null||p.focus()})})):(B.innerHTML="",B.hidden=!0))}function lt(e,t){const a=Ae(e);return`${e}::${t??""}::${a?a.templates.join("|"):""}`}const ct=[{label:"Energy",value:"Unknown"},{label:"Hunger",value:"Unknown"},{label:"Bond",value:"Unknown"}],dt=["Local companion loop has not reported any recent signals yet."];function ut(e,t){const a=e.backendStatus&&typeof e.backendStatus=="object"?e.backendStatus:{},n=t.backendStatus&&typeof t.backendStatus=="object"?t.backendStatus:{};return{degraded:!!(a.degraded||n.degraded||e.degraded||t.degraded),reason:a.reason||n.reason||"",endpoint:a.endpoint||n.endpoint||"",legacyEndpoint:a.legacyEndpoint||n.legacyEndpoint||"",retryable:a.retryable??n.retryable??!0}}function Le(e){var B;const t=e&&typeof e=="object"?e:{},a=t.snapshot&&typeof t.snapshot=="object"?t.snapshot:{},n=t.version==="v2"&&t.companion&&typeof t.companion=="object"?t.companion:t,s=n.mood&&typeof n.mood=="object"?n.mood:{},c=Array.isArray(n.vitals)&&n.vitals.length?n.vitals:ct,g=Array.isArray(n.recentSignals)&&n.recentSignals.length?n.recentSignals:dt,u=Array.isArray(n.recentInteractions)&&n.recentInteractions.length?n.recentInteractions.map(l=>({kind:Ze((l==null?void 0:l.kind)||ze(l)),title:(l==null?void 0:l.title)||"Companion signal",detail:(l==null?void 0:l.detail)||"No detail published yet.",timestamp:(l==null?void 0:l.timestamp)||"Pending",source:(l==null?void 0:l.source)||"Memory"})):Qe,h=a.profile&&typeof a.profile=="object"?a.profile:t.profile&&typeof t.profile=="object"?t.profile:{},f=ut(t,n),p=typeof t.dataSource=="string"&&t.dataSource.trim()||typeof n.dataSource=="string"&&n.dataSource.trim()||(f.degraded?"local-fallback":t.version==="v2"?"backend-v2":"backend"),b=a.relationship&&typeof a.relationship=="object"?a.relationship:t.relationship&&typeof t.relationship=="object"?t.relationship:{},d=a.progress&&typeof a.progress=="object"?a.progress:t.progress&&typeof t.progress=="object"?t.progress:{},_=Array.isArray(a.proactiveSignals)&&a.proactiveSignals.length?a.proactiveSignals.map(l=>({key:(l==null?void 0:l.key)||"signal",label:(l==null?void 0:l.label)||"Signal",detail:(l==null?void 0:l.detail)||"No proactive detail published yet.",dueAt:(l==null?void 0:l.dueAt)||null})):Array.isArray(t.proactiveSignals)&&t.proactiveSignals.length?t.proactiveSignals.map(l=>({key:(l==null?void 0:l.key)||"signal",label:(l==null?void 0:l.label)||"Signal",detail:(l==null?void 0:l.detail)||"No proactive detail published yet.",dueAt:(l==null?void 0:l.dueAt)||null})):[],O=d.stage==="starter"?{title:"Starter ritual",detail:"The companion is still in its first pet-core loop. Feed, Pat, and Wake actions now build persistent relationship and progression state."}:{title:"Stable ritual",detail:"The companion loop is carrying forward pet-core state instead of relying on temporary seed placeholders."},R=u.length,K=((B=u.find(l=>J.includes(l.kind)))==null?void 0:B.kind)||u[0].kind,P=k(K),A=[{label:"Connection",value:f.degraded?"Degraded":"Live link",detail:f.degraded?"Running with a labeled degraded backend snapshot.":`Reading ${t.version==="v2"?"v2 companion":"runtime"} state from the active surface.`,tone:f.degraded?"warning":"cool"},{label:"Bond arc",value:b.level||s.label||"Settling",detail:b.note||s.note||"Relationship state has not been published yet.",tone:"warm"},{label:"Next ritual",value:d.nextMilestone||O.title,detail:O.detail,tone:"neutral"},{label:"Timeline",value:`${R} ${R===1?"entry":"entries"}`,detail:`${P} is the most visible recent interaction lane.`,tone:"cool"}];return{version:t.version||"legacy",petName:n.petName||"Companion",statusLine:n.statusLine||"Waiting for the first local update.",loopMode:n.loopMode||"Companion seed state",lastCheckIn:n.lastCheckIn||"Pending",adapterLabel:n.adapterLabel||"Seed state adapter",loopHint:n.loopHint||"The browser companion can stay expressive while the runtime surface evolves.",mood:{label:s.label||"Settling",note:s.note||"No mood note has been published yet."},memoryTitle:n.memoryTitle||"Memory summary",memorySummary:n.memorySummary||"No memory summary is available yet. The surface still keeps a readable ritual rhythm.",relationship:{level:b.level||"Unknown",note:b.note||"Relationship state has not been published yet."},progress:{stage:d.stage||"legacy",progressLabel:d.progressLabel||"Legacy loop",nextMilestone:d.nextMilestone||null},profile:{species:h.species||null,archetype:h.archetype||null},degraded:f.degraded,dataSource:p,dataSourceLabel:p==="local-fallback"?"Degraded backend snapshot":p,backendStatus:f,retryGuidance:"Use Refresh mood after the backend companion endpoint recovers.",proactiveSignals:_,onboarding:O,vitals:c,recentSignals:g,recentInteractions:u,highlightCards:A}}function pt(e){const t=String(e??"").trim().match(/^(\d{1,3})%$/);if(!t)return null;const a=Number.parseInt(t[1],10);return Number.isFinite(a)?Math.max(0,Math.min(100,a)):null}function mt(e){const t=String(e??"").trim().toLowerCase();return t.includes("play")||t.includes("joy")||t.includes("happy")||t.includes("bright")?"playful":t.includes("alert")||t.includes("attentive")?"alert":t.includes("calm")||t.includes("cozy")||t.includes("rest")||t.includes("settl")||t.includes("comfort")?"calm":t.includes("sleep")||t.includes("tired")||t.includes("low")?"sleepy":"curious"}function ft(e){return e.map(t=>{const a=t.label||"State",n=t.value||"Unknown",s=pt(n),c=s!==null?`<div class="metric-meter" aria-hidden="true"><span class="metric-meter-fill" style="width:${s}%"></span></div>`:"";return`
        <article class="metric-card">
          <span class="metric-label">${i(a)}</span>
          <strong class="metric-value">${i(n)}</strong>
          ${c}
        </article>
      `}).join("")}function ht(e){return e.map(t=>`<li class="signal-item">${i(t)}</li>`).join("")}function gt(e){return e.length?e.map(t=>{const a=t.dueAt?` <span class="signal-time">${i(t.dueAt)}</span>`:"";return`<li class="signal-item"><strong>${i(t.label)}</strong>: ${i(t.detail)}${a}</li>`}).join(""):'<li class="signal-item">No proactive rituals are scheduled yet.</li>'}function bt(e){const t=e.reduce((a,n)=>(a.all+=1,a[n.kind]=(a[n.kind]||0)+1,a),{all:0,pat:0,feed:0,wake:0,signal:0,fallback:0});return X.map(a=>({kind:a,label:k(a),count:t[a]||0}))}function vt(e,t){return bt(e).map((a,n)=>{const s=$e(n);return`
        <button
          class="timeline-filter${a.kind===t?" is-active":""}"
          type="button"
          data-role="timeline-filter"
          data-filter-kind="${i(a.kind)}"
          data-filter-shortcut="${i(s.key)}"
          aria-pressed="${a.kind===t?"true":"false"}"
        >
          <span>${i(a.label)}</span>
          <span class="timeline-filter-shortcut" aria-hidden="true">${i(s.label)}</span>
          <span class="timeline-filter-count">${i(a.count)}</span>
        </button>
      `}).join("")}function Ce(e,t){const a=E(t),n=a==="all"?e:e.filter(s=>s.kind===a);if(n.length===0){const s=k(a).toLowerCase();return`
      <div class="timeline-empty" data-role="timeline-empty">
        <p class="timeline-empty-title">No ${i(s)} interactions yet.</p>
        <p class="timeline-empty-hint">
          Use Pat, Feed, or Wake above—or switch back to All—to log the next companion moment.
        </p>
      </div>
    `}return n.map(s=>{const c=Xe(s.timestamp),g=k(s.kind);return`
        <article class="interaction-card interaction-card-${i(s.kind)}">
          <div class="interaction-head">
            <div class="interaction-body">
              <h3 class="interaction-title">${i(s.title)}</h3>
              <p class="interaction-detail">${i(s.detail)}</p>
            </div>
            <div class="interaction-meta">
              <span class="interaction-kind interaction-kind-${i(s.kind)}">${i(g)}</span>
              <span class="interaction-source" title="${i(s.source)}">${i(s.source)}</span>
            </div>
          </div>
          <time
            class="interaction-time"
            ${c.machine?`datetime="${i(c.machine)}"`:""}
            ${c.exact?`title="${i(c.exact)}"`:""}
          >${i(c.label)}</time>
        </article>
      `}).join("")}function yt(e,t){var s,c,g;const a=[e==null?void 0:e.backendStatus,(s=e==null?void 0:e.companion)==null?void 0:s.backendStatus,t==null?void 0:t.backendStatus];for(const u of a)if(typeof u=="string"){const h=u.trim().toLowerCase();if(h&&h!=="live")return{status:h,reason:u.trim()}}else if(u&&typeof u=="object"){if(typeof u.status=="string"){const h=u.status.trim().toLowerCase();if(h&&h!=="live")return{status:h,reason:u.reason||h}}if(u.degraded===!0)return{status:"degraded",reason:u.reason||"backend_degraded"}}const n=`${(e==null?void 0:e.loopMode)??""} ${(e==null?void 0:e.adapterLabel)??""} ${(t==null?void 0:t.loopMode)??""} ${(t==null?void 0:t.adapterLabel)??""}`.toLowerCase();return n.includes("offline")?{status:"offline",reason:"backend_offline"}:(t==null?void 0:t.degraded)===!0||(e==null?void 0:e.degraded)===!0||((c=e==null?void 0:e.companion)==null?void 0:c.degraded)===!0||(e==null?void 0:e.dataSource)==="local-fallback"||(t==null?void 0:t.dataSource)==="local-fallback"||n.includes("degraded")?{status:"degraded",reason:((g=t==null?void 0:t.backendStatus)==null?void 0:g.reason)||"backend_degraded"}:null}function Te(e,t){var h;const a=yt(e,t);if(!a)return t;const n=a.status==="offline",s=n?"Offline":"Degraded",c=n?"Companion backend is offline; showing degraded state instead of live data.":"Companion backend is degraded; live sync is currently unavailable.",g=Array.isArray(t.highlightCards)?t.highlightCards.map(f=>f.label==="Connection"||f.value==="Live link"?{...f,value:s,tone:"warning",detail:f.detail&&!/live/i.test(f.detail)?f.detail:c}:f):[],u=/live/i.test(String(t.dataSourceLabel??""))?n?"Offline snapshot":"Degraded backend snapshot":t.dataSourceLabel;return{...t,degraded:!0,dataSourceLabel:u,backendStatus:{...t.backendStatus,degraded:!0,status:a.status,reason:((h=t.backendStatus)==null?void 0:h.reason)||a.reason},highlightCards:g}}function kt(e){if(!e.degraded)return"";const t=[e.backendStatus.endpoint,e.backendStatus.legacyEndpoint].filter(Boolean).join(" -> "),a=String(e.backendStatus.reason||"backend_unavailable"),n=a.includes("401")||a.includes("403");return`
    <section class="panel panel-degraded" role="status">
      <p class="section-label">Degraded mode</p>
      <h2>Backend companion state unavailable</h2>
      <p class="panel-copy">
        Showing a labeled degraded backend snapshot so the surface remains explorable without pretending the backend is healthy.
      </p>
      <ul class="signal-list">
        <li class="signal-item"><strong>Surface source:</strong> ${i(e.dataSourceLabel)}</li>
        <li class="signal-item"><strong>Backend error:</strong> ${i(a)}</li>
        ${t?`<li class="signal-item"><strong>Attempted endpoints:</strong> ${i(t)}</li>`:""}
        <li class="signal-item"><strong>Retry:</strong> ${i(e.retryGuidance)}</li>
        ${n?'<li class="signal-item"><strong>Authentication:</strong> <a href="/admin" data-role="degraded-admin-link">Sign in at /admin</a> to restore authenticated companion sync.</li>':""}
      </ul>
    </section>
  `}function St(e){return e.map(t=>`
        <article class="hero-highlight hero-highlight-${i(t.tone)}">
          <span class="hero-highlight-label">${i(t.label)}</span>
          <strong class="hero-highlight-value">${i(t.value)}</strong>
          <p class="hero-highlight-detail">${i(t.detail)}</p>
        </article>
      `).join("")}function $t(e,t="all",a=null){const n=Te(e,Le(e)),s=E(t),c=mt(n.mood.label),g=a!=null&&a.action?` is-reacting is-reacting-${i(a.action)}`:"",u=a!=null&&a.label?`<span class="pet-reaction-badge" data-role="pet-reaction">${i(a.label)}</span>`:"";return`
    ${kt(n)}
    <div class="panel-grid">
      <section class="panel panel-highlights" aria-labelledby="surface-status-heading">
        <div class="panel-copy-stack">
          <p class="section-label">Surface status</p>
          <h2 id="surface-status-heading">Companion rhythm at a glance</h2>
          <p class="panel-copy">
            A quick read on connection health, bond direction, next ritual, and the recent timeline cadence.
          </p>
        </div>
        <div class="hero-highlight-grid">
          ${St(n.highlightCards)}
        </div>
      </section>

      <section class="panel panel-pet" aria-labelledby="companion-name">
        <div class="pet-avatar-stage">
          <button
            class="pet-avatar${g}"
            type="button"
            data-role="avatar-pat"
            data-mood="${i(c)}"
            data-degraded="${n.degraded?"true":"false"}"
            aria-label="Send a quick pat to ${i(n.petName)}"
            title="Click to pat ${i(n.petName)}"
          >
            <span class="pet-core" aria-hidden="true">
              <span class="pet-face">
                <span class="pet-eyes">
                  <span class="pet-eye"></span>
                  <span class="pet-eye"></span>
                </span>
                <span class="pet-cheeks">
                  <span class="pet-cheek"></span>
                  <span class="pet-cheek"></span>
                </span>
                <span class="pet-mouth"></span>
              </span>
            </span>
          </button>
          ${u}
        </div>
        <div class="panel-copy-stack">
          <p class="section-label">Companion</p>
          <h2 id="companion-name">${i(n.petName)}</h2>
          <p class="status-line">${i(n.statusLine)}</p>
          <dl class="meta-list">
            <div>
              <dt>Loop mode</dt>
              <dd>${i(n.loopMode)}</dd>
            </div>
            <div>
              <dt>Last check-in</dt>
              <dd>${i(n.lastCheckIn)}</dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>${i([n.profile.species,n.profile.archetype].filter(Boolean).join(" · ")||"Companion profile")}</dd>
            </div>
            <div>
              <dt>Connection</dt>
              <dd>${i(n.dataSourceLabel)}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section class="panel panel-mood" aria-labelledby="mood-heading">
        <p class="section-label">Mood</p>
        <h2 id="mood-heading">${i(n.mood.label)}</h2>
        <p class="panel-copy">${i(n.mood.note)}</p>
        <p class="hint-text">${i(n.loopHint)}</p>
      </section>

      <section class="panel panel-arc" aria-labelledby="arc-heading">
        <p class="section-label">Pet arc</p>
        <h2 id="arc-heading">${i(n.relationship.level)}</h2>
        <p class="panel-copy">${i(n.relationship.note)}</p>
        <ul class="signal-list">
          <li class="signal-item"><strong>Stage:</strong> ${i(n.progress.progressLabel)}</li>
          <li class="signal-item"><strong>Ritual:</strong> ${i(n.onboarding.title)}</li>
          <li class="signal-item">${i(n.onboarding.detail)}</li>
          ${n.progress.nextMilestone?`<li class="signal-item"><strong>Next milestone:</strong> ${i(n.progress.nextMilestone)}</li>`:""}
        </ul>
      </section>

      <section class="panel panel-memory" aria-labelledby="memory-heading">
        <p class="section-label">Memory summary</p>
        <h2 id="memory-heading">${i(n.memoryTitle)}</h2>
        <p class="panel-copy">${i(n.memorySummary)}</p>
        <ul class="signal-list">
          ${ht(n.recentSignals)}
        </ul>
      </section>

      <section class="panel panel-rituals" aria-labelledby="ritual-heading">
        <p class="section-label">Active rituals</p>
        <h2 id="ritual-heading">Proactive signals</h2>
        <ul class="signal-list">
          ${gt(n.proactiveSignals)}
        </ul>
      </section>

      <section class="panel panel-history" aria-labelledby="timeline-heading">
        <p class="section-label">Recent interactions</p>
        <h2 id="timeline-heading">Companion timeline</h2>
        <div class="timeline-filter-bar" data-role="timeline-filter-bar">
          ${vt(n.recentInteractions,s)}
        </div>
        <div class="interaction-list" data-role="interaction-list">
          ${Ce(n.recentInteractions,s)}
        </div>
      </section>

      <section class="panel panel-wide" aria-labelledby="widgets-heading">
        <p class="section-label">State widgets</p>
        <h2 id="widgets-heading">Pet loop snapshot</h2>
        <div class="metric-grid">
          ${ft(n.vitals)}
        </div>
      </section>
    </div>
  `}function At(e,t){const a=t instanceof Error&&t.message?t.message:"Unknown adapter error",n=a.includes("401")||a.includes("403"),s=n?"Sign in through the Admin console or provide a valid admin session to publish actions.":"Your draft note was preserved so you can retry once the companion backend responds.";return`
    <div class="action-error-copy">
      <p class="action-error-title">${i(e)} action could not be sent</p>
      <p class="action-error-detail">${i(s)} <code class="action-error-code">${i(a)}</code></p>
    </div>
    <div class="action-error-controls">
      <button class="action-error-button is-primary" type="button" data-role="action-error-retry">Retry ${i(e)}</button>
      ${n?'<a class="action-error-button" href="/admin" data-role="action-error-admin-link">Admin login</a>':""}
      <button class="action-error-button" type="button" data-role="action-error-dismiss">Dismiss</button>
    </div>
  `}function ke(e){const t=e instanceof Error?e.message:"Unknown adapter error",a=t.includes("401")||t.includes("403");return`
    <section class="panel panel-error" role="alert">
      <p class="section-label">Adapter state</p>
      <h2>Companion unavailable</h2>
      <p class="panel-copy">${i(t)}</p>
      <p class="hint-text">
        ${a?"Your admin session is missing or expired. Sign in at /admin and retry loading companion state.":"The surface stays bootable even when the local adapter cannot provide state."}
      </p>
      <div class="action-error-controls">
        <button class="action-error-button is-primary" type="button" data-role="state-error-retry">Retry</button>
        <a class="action-error-button" href="/admin" data-role="state-error-admin-link">Admin login</a>
      </div>
    </section>
  `}function Lt(){return`
    <div class="loading-panel" role="status" aria-label="Loading local companion state">
      <span class="sr-only">Loading local companion state...</span>
      <div class="skeleton-grid" aria-hidden="true">
        <div class="skeleton-card skeleton-wide">
          <div class="skeleton-line skeleton-short"></div>
          <div class="skeleton-line skeleton-medium"></div>
          <div class="skeleton-row">
            <div class="skeleton-tile"></div>
            <div class="skeleton-tile"></div>
            <div class="skeleton-tile"></div>
            <div class="skeleton-tile"></div>
          </div>
        </div>
        <div class="skeleton-card skeleton-span-7">
          <div class="skeleton-line skeleton-short"></div>
          <div class="skeleton-line skeleton-long"></div>
          <div class="skeleton-line skeleton-medium"></div>
        </div>
        <div class="skeleton-card skeleton-span-5">
          <div class="skeleton-line skeleton-short"></div>
          <div class="skeleton-line skeleton-long"></div>
        </div>
      </div>
    </div>
  `}function Ct(){return`
    <main class="companion-shell" data-surface="pet-companion">
      <a class="skip-link" href="#companion-stage">Skip to companion state</a>
      <section class="hero-card">
        <div class="hero-copy">
          <p class="eyebrow">Pet companion surface</p>
          <h1>A calm browser companion with a readable ritual loop</h1>
          <p class="hero-note">
            This surface turns companion mood, memory, rituals, and interaction history into one pet-facing view that
            can stay understandable even when the backend drops into degraded snapshot mode.
          </p>
        </div>
        <div class="hero-actions">
          <div class="hero-utility-row">
            <span class="status-pill" data-role="adapter-status">Adapter: seed state adapter</span>
            <button
              class="shortcut-help-toggle"
              type="button"
              data-role="shortcut-help-toggle"
              aria-expanded="false"
              aria-controls="shortcut-help-card"
            >
              Shortcuts ?
            </button>
          </div>
          <section
            class="shortcut-help"
            id="shortcut-help-card"
            data-role="shortcut-help"
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcut-help-heading"
            hidden
          >
            <div class="shortcut-help-header">
              <p class="shortcut-help-title" id="shortcut-help-heading" data-role="shortcut-help-title" tabindex="0">Keyboard shortcuts</p>
              <button
                class="shortcut-help-close"
                type="button"
                data-role="shortcut-help-close"
                aria-label="Close shortcut help"
              >
                Close
              </button>
            </div>
            ${ot()}
          </section>
          <div class="sr-only" data-role="live-region" aria-live="polite" aria-atomic="true"></div>
          <div class="note-stack">
            <label class="note-label" data-role="action-note-label" for="action-note">Interaction note</label>
            <textarea
              class="note-input"
              id="action-note"
              data-role="action-note"
              rows="3"
              maxlength="160"
              aria-describedby="action-note-hint action-note-status"
              placeholder="Optional note for the next pat, feed, or wake."
            ></textarea>
            <p class="note-hint" id="action-note-hint" data-role="action-note-hint">Optional context travels into the companion timeline.</p>
            <div class="note-actions">
              <div class="note-status" id="action-note-status" data-role="action-note-status" data-status-tone="idle">
                <span class="note-status-label" data-role="action-note-status-label">Composer idle</span>
                <span class="note-status-detail" data-role="action-note-status-detail">
                  Select Pat, Feed, or Wake to focus the draft composer.
                </span>
              </div>
              <button class="note-clear-button" type="button" data-role="action-note-clear">Clear draft</button>
            </div>
            <div class="composer-templates" data-role="composer-templates" hidden></div>
            <div class="composer-template-actions" data-role="composer-template-actions" hidden></div>
            <div class="composer-guide" data-role="composer-guide" hidden></div>
          </div>
          <div class="companion-actions" data-role="action-buttons">
            <button class="action-button" type="button" data-action="pat">Pat</button>
            <button class="action-button" type="button" data-action="feed">Feed</button>
            <button class="action-button" type="button" data-action="wake">Wake</button>
          </div>
          <button class="refresh-button" type="button" data-action="refresh">Refresh mood</button>
        </div>
      </section>

      <div class="action-error-banner" data-role="action-error" role="alert" hidden></div>

      <section class="companion-stage" id="companion-stage" tabindex="-1" data-role="content">
        ${Lt()}
      </section>
    </main>
  `}const ee=Symbol("petCompanionCleanup"),ie=160,Tt={pat:"Happy purr!",feed:"Snack enjoyed!",wake:"Perked right up!"};async function wt(e,{adapter:t=le()}={}){if(!e)throw new Error("A target element is required to render the pet companion surface.");typeof e[ee]=="function"&&e[ee](),e.innerHTML=Ct();const a=e.ownerDocument,n=e.querySelector('[data-role="content"]'),s=e.querySelector('[data-role="action-error"]'),c=e.querySelector('[data-action="refresh"]'),g=e.querySelector('[data-role="adapter-status"]'),u=e.querySelector('[data-role="shortcut-help-toggle"]'),h=e.querySelector('[data-role="shortcut-help"]'),f=e.querySelector('[data-role="shortcut-help-title"]'),p=e.querySelector('[data-role="shortcut-help-close"]'),b=e.querySelector('[data-role="live-region"]'),d=e.querySelector('[data-role="action-note"]'),_=e.querySelector('[data-role="action-note-label"]'),O=e.querySelector('[data-role="action-note-hint"]'),R=e.querySelector('[data-role="action-note-status"]'),K=e.querySelector('[data-role="action-note-status-label"]'),P=e.querySelector('[data-role="action-note-status-detail"]'),A=e.querySelector('[data-role="action-note-clear"]'),B=e.querySelector('[data-role="composer-templates"]'),l=e.querySelector('[data-role="composer-template-actions"]'),V=e.querySelector('[data-role="composer-guide"]'),q=[...e.querySelectorAll('[data-role="action-buttons"] [data-action]')];let L="all",N=null,S=null,T=!1,y="",w=!1,$=!1,x=0,I=null,te=null,H=null,ce=null;function W(o,{degraded:r=!1}={}){g&&(g.textContent=o,g.classList.toggle("is-degraded",r))}function ne(){s&&(s.innerHTML="",s.hidden=!0)}function de(){var o;(o=n==null?void 0:n.querySelector('[data-role="state-error-retry"]'))==null||o.addEventListener("click",()=>{U()})}function we(o,r){var m,v;if(!s||!N){n.innerHTML=ke(r),de();return}s.innerHTML=At(k(o),r),s.hidden=!1,(m=s.querySelector('[data-role="action-error-retry"]'))==null||m.addEventListener("click",()=>{z(o)}),(v=s.querySelector('[data-role="action-error-dismiss"]'))==null||v.addEventListener("click",()=>{ne(),d==null||d.focus()})}function ue(o){if(!o||typeof o!="object")return!1;if("tagName"in o&&["INPUT","TEXTAREA","SELECT"].includes(String(o.tagName).toUpperCase())||o.isContentEditable===!0)return!0;if(typeof o.getAttribute=="function"){const r=o.getAttribute("contenteditable");if(r===""||String(r).toLowerCase()==="true")return!0}return typeof o.closest=="function"?!!o.closest('[contenteditable=""], [contenteditable="true"]'):!1}function Ee(o){return!o||typeof o!="object"||!("closest"in o)?null:o.closest('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]')}function D(){const o=!!S;q.forEach(r=>{const v=r.getAttribute("data-action")===L;r.classList.toggle("is-linked",v),r.classList.toggle("is-merge-blocked",o),r.setAttribute("data-filter-linked",v?"true":"false"),o?r.setAttribute("aria-disabled","true"):r.removeAttribute("aria-disabled")})}function C(o){const r=String(o??"").trim();!b||!r||(y===r&&(b.textContent=""),y=r,b.textContent=r)}function pe(){u&&(u.setAttribute("aria-expanded",T?"true":"false"),u.classList.toggle("is-active",T)),h&&(h.hidden=!T)}function Ie(o=!1){const r=[f,p].filter(Boolean),m=o?r[r.length-1]:r[0];m==null||m.focus()}function Y(o,r,{moveFocus:m=!1}={}){T=o,pe(),m&&(o?f==null||f.focus():u==null||u.focus()),C(r)}function Be(o){return!!(o&&(h!=null&&h.contains(o)||u!=null&&u.contains(o)))}function _e(){const o=n==null?void 0:n.querySelector('[data-role="interaction-list"]'),r=n==null?void 0:n.querySelector('[data-role="timeline-filter-bar"]');return!N||!o||!r?!1:([...r.querySelectorAll('[data-role="timeline-filter"]')].forEach(v=>{const F=v.getAttribute("data-filter-kind")===L;v.classList.toggle("is-active",F),v.setAttribute("aria-pressed",F?"true":"false")}),o.innerHTML=Ce(N.recentInteractions,L),D(),M(),!0)}function ae(o,{announcement:r}={}){const m=E(o);m!==L&&(j(),L=m,_e()||ge(),C(r))}function j(){S=null}function Pe(){d.value="",d.focus(),j(),D(),M(),C("Draft cleared.")}function De(o){if(!S)return;const r=d.value.trim();o==="append"&&r?d.value=`${r}
${S}`.slice(0,ie):d.value=S.slice(0,ie),d.focus(),j(),D(),M(),C(`${k(L)} template ${o==="append"?"appended to":"replaced"} draft.`)}function Me(o){S=o}const Ne={actionNote:d,actionNoteLabel:_,actionNoteHint:O,actionNoteStatus:R,actionNoteStatusLabel:K,actionNoteStatusDetail:P,actionNoteClear:A,composerTemplates:B,composerTemplateActions:l,composerGuide:V};function M(o=!0){const r=lt(L,S),m=o||r!==ce;ce=r,rt({refs:Ne,selectedTimelineFilter:L,pendingTemplateValue:S,isBusy:w,shouldRebuild:m,clearPendingTemplateAction:j,applyTemplateToDraft:De,setPendingTemplateValue:Me,setTimelineFilter:ae,syncLinkedActionButtons:D,announce:C,syncComposerContext:M})}function Z(o){w=o,c.disabled=o,q.forEach(m=>{m.disabled=o}),d&&(d.disabled=o),A&&(A.disabled=o||!(d!=null&&d.value.trim())&&!S),e.querySelectorAll('[data-role="composer-template"], [data-role="template-merge-action"], [data-role="composer-shortcut"], [data-role="timeline-filter"], [data-role="avatar-pat"]').forEach(m=>{m.disabled=o})}function xe(o){$||(H&&clearTimeout(H),te={action:o,label:Tt[o]||"Noted!"},H=setTimeout(()=>{var r,m;$||(te=null,H=null,(r=n==null?void 0:n.querySelector('[data-role="avatar-pat"]'))==null||r.classList.remove("is-reacting",`is-reacting-${o}`),(m=n==null?void 0:n.querySelector('[data-role="pet-reaction"]'))==null||m.remove())},2400))}d==null||d.addEventListener("input",()=>{S&&(j(),D()),M(!1)}),A==null||A.addEventListener("click",()=>{Pe()}),u==null||u.addEventListener("click",()=>{Y(!T,`Shortcut help ${T?"closed":"opened"}.`,{moveFocus:!0})}),p==null||p.addEventListener("click",()=>{Y(!1,"Shortcut help closed.",{moveFocus:!0})});function me(o){if(!T||Be(o.target))return;const r=Ee(o.target),m=!!(h!=null&&h.contains(a.activeElement));Y(!1,"Shortcut help closed.",{moveFocus:!r&&m})}function fe(o){var v;if($)return;if(o.key==="Escape"&&S){o.preventDefault(),j(),D(),M(),C("Template merge cancelled.");return}if(o.key==="Escape"&&T){o.preventDefault(),Y(!1,"Shortcut help closed.",{moveFocus:!0});return}if(o.key==="Tab"&&T){const F=[f,p].filter(Boolean);if(!F.length)return;const Fe=e.ownerDocument.activeElement,oe=F.indexOf(Fe);if(oe===-1){o.preventDefault(),Ie(o.shiftKey);return}const Oe=o.shiftKey?(oe-1+F.length)%F.length:(oe+1)%F.length;o.preventDefault(),(v=F[Oe])==null||v.focus();return}if(o.key==="?"&&!ue(o.target)){o.preventDefault(),Y(!T,`Shortcut help ${T?"closed":"opened"}.`,{moveFocus:!0});return}if(!o.altKey||o.ctrlKey||o.metaKey||o.shiftKey||ue(o.target))return;const r=Number.parseInt(o.key,10)-1;if(Number.isNaN(r)||r<0||r>=X.length)return;o.preventDefault();const m=X[r];ae(m,{announcement:`Timeline filter set to ${k(m)}.`})}function he(){$||w||a.visibilityState==="visible"&&U()}a.addEventListener("click",me),a.addEventListener("keydown",fe),a.addEventListener("visibilitychange",he);async function z(o){var m;if(!o||w||$)return;if(S){C("Resolve template merge before sending."),(m=l==null?void 0:l.querySelector('[data-merge-mode="replace"]'))==null||m.focus();return}if(typeof t.performAction!="function"){W("Adapter: action unavailable"),C(`${k(o)} action is unavailable in the current adapter.`);return}const r=typeof(d==null?void 0:d.value)=="string"?d.value.trim().slice(0,ie):"";ne(),Z(!0),W(`Adapter: sending ${o}`),C(`Sending ${k(o)} action.`);try{if(await t.performAction(o,r||void 0),$)return;j(),L=E(o),d&&(d.value=""),xe(o);const v=await U();if($)return;C(v?`${k(o)} action sent.`:`${k(o)} action sent, but refreshing companion state failed.`)}catch(v){if($)return;we(o,v),W("Adapter: action failed",{degraded:!0}),Z(!1),C(`${k(o)} action failed.`)}}d==null||d.addEventListener("keydown",o=>{if(o.key==="Escape"&&S){o.preventDefault(),j(),D(),M(),C("Template merge cancelled.");return}if(o.key==="Enter"&&(o.ctrlKey||o.metaKey)&&!Q(L)){o.preventDefault(),C(nt(L));return}o.key==="Enter"&&(o.ctrlKey||o.metaKey)&&Q(L)&&(o.preventDefault(),z(L))});function ge(){var r;if(!N){D(),M();return}n.innerHTML=$t(N,L,te),D(),M(),[...n.querySelectorAll('[data-role="timeline-filter"]')].forEach(m=>{m.addEventListener("click",()=>{const v=E(m.getAttribute("data-filter-kind"));ae(v,{announcement:`Timeline filter set to ${k(v)}.`})})}),(r=n.querySelector('[data-role="avatar-pat"]'))==null||r.addEventListener("click",()=>{z("pat")})}async function U(){if($)return!1;const o=++x;I&&(I.abort(),I=null);const r=typeof AbortController=="function"?new AbortController:null;I=r,ne(),Z(!0),c.textContent="Refreshing...",W("Adapter: syncing companion state");try{const m=await t.getCompanionState(r?{signal:r.signal}:void 0);if($||o!==x)return!1;const v=Te(m,Le(m));return N=v,ge(),W(`Adapter: ${v.adapterLabel}`,{degraded:v.degraded}),!0}catch(m){return $||o!==x||(N=null,n.innerHTML=ke(m),de(),W("Adapter: degraded",{degraded:!0}),C("Companion state unavailable.")),!1}finally{I===r&&(I=null),!$&&o===x&&(Z(!1),c.textContent="Refresh mood")}}for(const o of q)o.addEventListener("click",async()=>{const r=o.getAttribute("data-action");await z(r)});c.addEventListener("click",()=>{U()});function be(){$=!0,x+=1,I&&(I.abort(),I=null),H&&(clearTimeout(H),H=null),a.removeEventListener("click",me),a.removeEventListener("keydown",fe),a.removeEventListener("visibilitychange",he),delete e[ee]}return e[ee]=be,D(),pe(),M(),await U(),{destroy:be,reload:U}}const re=document.getElementById("app");re&&wt(re,{adapter:Je()}).catch(e=>{const t=i(e instanceof Error?e.message:"Unknown startup error");re.innerHTML=`
      <main class="companion-shell" data-surface="pet-companion">
        <section class="panel panel-error">
          <p class="section-label">Bootstrap error</p>
          <h1>Surface failed to start</h1>
          <p class="panel-copy">${t}</p>
        </section>
      </main>
    `});
