(function(){const t=document.createElement("link").relList;if(t&&t.supports&&t.supports("modulepreload"))return;for(const i of document.querySelectorAll('link[rel="modulepreload"]'))a(i);new MutationObserver(i=>{for(const c of i)if(c.type==="childList")for(const h of c.addedNodes)h.tagName==="LINK"&&h.rel==="modulepreload"&&a(h)}).observe(document,{childList:!0,subtree:!0});function n(i){const c={};return i.integrity&&(c.integrity=i.integrity),i.referrerPolicy&&(c.referrerPolicy=i.referrerPolicy),i.crossOrigin==="use-credentials"?c.credentials="include":i.crossOrigin==="anonymous"?c.credentials="omit":c.credentials="same-origin",c}function a(i){if(i.ep)return;i.ep=!0;const c=n(i);fetch(i.href,c)}})();const Ie=Object.freeze({petName:"Mochi",statusLine:"Resting near the browser edge, ready for the next ritual check-in.",loopMode:"Companion seed state",lastCheckIn:"2026-04-10 03:30",adapterLabel:"Seed state adapter",loopHint:"A shipped seed state is active until the live companion endpoint publishes richer state.",mood:{label:"Curious",note:"Ready to nudge the next companion interaction with a calm status pulse."},memoryTitle:"Short-term memory",memorySummary:"Keeps the latest ritual cues nearby so the companion can feel consistent while running on a shipped seed state.",vitals:[{label:"Energy",value:"76%"},{label:"Hunger",value:"Snack soon"},{label:"Bond",value:"Growing"},{label:"Focus",value:"Watching queue"}],recentSignals:["Last pat received 2 minutes ago.","Quiet window open for another 18 minutes.","Next nudge stays on the seed state until the live endpoint is available."],recentInteractions:[{kind:"pat",title:"Pat interaction",detail:"A calm pat kept Mochi settled on the browser ledge.",timestamp:"2026-04-10T03:28:00.000Z",source:"Seed state adapter"},{kind:"signal",title:"Status pulse",detail:"The local adapter emitted a lightweight keep-alive signal.",timestamp:"2026-04-10T03:30:00.000Z",source:"Seed state adapter"}]});function Pe(e){return JSON.parse(JSON.stringify(e))}function oe(e=Ie){return{async getCompanionState(){return await Promise.resolve(),Pe(e)}}}async function Be(e){try{return await e.getCompanionState()}catch{return oe().getCompanionState()}}function Me(e,{reason:t,endpoint:n,legacyEndpoint:a}){const i=String(t||"backend_unavailable").trim()||"backend_unavailable",c=[n,a].filter(Boolean);return{...e,loopMode:"Degraded backend snapshot",adapterLabel:"Degraded backend snapshot",loopHint:"Backend companion state is unavailable. This labeled degraded snapshot keeps the surface explorable, but it is not live backend data.",recentSignals:[`Backend sync failed: ${i}.`,"Retry after the companion backend recovers to restore live state.",...Array.isArray(e==null?void 0:e.recentSignals)?e.recentSignals:[]],recentInteractions:[{kind:"fallback",title:"Degraded backend snapshot",detail:`The backend companion state could not be loaded from ${c.join(" -> ")||n}. Showing a degraded backend snapshot instead.`,timestamp:new Date().toISOString(),source:"Backend degraded"},...(Array.isArray(e==null?void 0:e.recentInteractions)?e.recentInteractions:[]).map(h=>({...h,source:`${(h==null?void 0:h.source)||"Seed state adapter"} · degraded snapshot`}))],degraded:!0,dataSource:"local-fallback",backendStatus:{degraded:!0,source:"backend",reason:i,endpoint:n,legacyEndpoint:a||null,retryable:!0}}}function ue(e){var t,n;try{return((n=(t=globalThis.sessionStorage)==null?void 0:t.getItem(e))==null?void 0:n.trim())||""}catch{return""}}function De(){return String(globalThis.__ADMIN_SESSION_TOKEN__||ue("admin_session_token")).trim()}function Ne(){return String(globalThis.__ADMIN_API_KEY__||ue("admin_api_key")).trim()}function Fe(){const e={Accept:"application/json","Content-Type":"application/json"},t=De(),n=Ne();return t&&(e["x-admin-session"]=t),n&&(e["x-api-key"]=n),e}function qe({endpoint:e="/companion/state-v2",legacyEndpoint:t="/companion/state",actionEndpoint:n="/companion/actions",fetchImpl:a=(c=>(c=globalThis.fetch)==null?void 0:c.bind(globalThis))(),fallback:i=oe()}={}){return{async getCompanionState(){if(typeof a!="function")return i.getCompanionState();let h=!1;try{const u=await a(e,{headers:{Accept:"application/json"}});if(!u.ok&&t){h=!0;const b=await a(t,{headers:{Accept:"application/json"}});if(!b.ok)throw new Error(`companion_state_${b.status}`);const m=await b.json();if(!m||typeof m!="object")throw new Error("companion_state_invalid");return m}if(!u.ok)throw new Error(`companion_state_${u.status}`);const g=await u.json();if(!g||typeof g!="object")throw new Error("companion_state_invalid");return g}catch(u){const g=await Be(i);return Me(g,{reason:u instanceof Error?u.message:"backend_unavailable",endpoint:e,legacyEndpoint:h?t:null})}},async performAction(h,u){if(typeof a!="function")return{ok:!1,fallback:!0};const g=await a(n,{method:"POST",headers:Fe(),body:JSON.stringify({action:h,note:u})});if(!g.ok)throw new Error(`companion_action_${g.status}`);return g.json()}}}function s(e){return String(e).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;")}function H(e){return`${e.toISOString().slice(0,16).replace("T"," ")} UTC`}function ae(e,t,n,a){const i=Math.max(1,Math.round(Math.abs(e)/t)),c=i===1?n:a;return e>=0?`${i} ${c} ago`:`in ${i} ${c}`}function Re(e){const t=String(e??"").trim();if(!t||t.toLowerCase()==="pending")return{label:t||"Pending",exact:"",machine:""};const n=new Date(t);if(Number.isNaN(n.getTime()))return{label:t,exact:"",machine:""};const a=Math.round((Date.now()-n.getTime())/1e3),i=Math.abs(a);return i<45?{label:a>=0?"just now":"in moments",exact:H(n),machine:n.toISOString()}:i<3600?{label:ae(a,60,"min","mins"),exact:H(n),machine:n.toISOString()}:i<3600*24?{label:ae(a,3600,"hour","hours"),exact:H(n),machine:n.toISOString()}:i<3600*24*7?{label:ae(a,3600*24,"day","days"),exact:H(n),machine:n.toISOString()}:{label:H(n),exact:H(n),machine:n.toISOString()}}const je=[{kind:"signal",title:"Companion signal pending",detail:"No structured interaction timeline is available yet.",timestamp:"Pending",source:"Seed state adapter"}],G=["all","pat","feed","wake","signal","fallback"],U=["pat","feed","wake"];function me(e){return{key:String(e+1),label:`Alt+${e+1}`}}function _e(e){const t=String(e??"").trim().toLowerCase();return t==="pat"||t==="feed"||t==="wake"||t==="signal"?t:t==="fallback"?"fallback":"signal"}function Oe(e){const t=String((e==null?void 0:e.source)??"").trim().toLowerCase(),n=String((e==null?void 0:e.title)??"").trim().toLowerCase();return t.includes("fallback")||n.includes("fallback")||t.includes("degraded")||n.includes("degraded")?"fallback":n.includes("pat")?"pat":n.includes("feed")?"feed":n.includes("wake")?"wake":"signal"}function v(e){return e==="all"?"All":e==="pat"?"Pat":e==="feed"?"Feed":e==="wake"?"Wake":e==="fallback"?"Degraded":"Signal"}function A(e){const t=String(e??"").trim().toLowerCase();return G.includes(t)?t:"all"}function V(e){return U.includes(A(e))}function Ke(e){const t=A(e);return t==="pat"?{label:"Pat note",placeholder:"Optional note for the next pat.",hint:"Describe the comfort, bond, or calming signal you want the timeline to capture. Press Ctrl+Enter to send."}:t==="feed"?{label:"Feed note",placeholder:"Optional note for the next feed.",hint:"Add snack, refill, or appetite context so the feed entry reads clearly later. Press Ctrl+Enter to send."}:t==="wake"?{label:"Wake note",placeholder:"Optional note for the next wake.",hint:"Explain the nudge or prompt that should bring the companion back into motion. Press Ctrl+Enter to send."}:{label:"Interaction note",placeholder:"Optional note for the next pat, feed, or wake.",hint:"Optional context travels into the companion timeline."}}function He(e){const t=A(e);return V(t)?null:t==="signal"?{message:"Signal entries are read-only snapshots. Pick Pat, Feed, or Wake to focus the composer on a writable action.",shortcuts:U}:t==="fallback"?{message:"Degraded-state entries describe backend recovery only. Switch to Pat, Feed, or Wake before drafting the next note.",shortcuts:U}:{message:"Notes publish through Pat, Feed, or Wake actions. Pick one to focus the composer before writing.",shortcuts:U}}function ze(e){const t=A(e);return t==="signal"?"Signal entries are read-only. Pick Pat, Feed, or Wake before sending.":t==="fallback"?"Degraded-state entries are read-only. Pick Pat, Feed, or Wake before sending.":"Pick Pat, Feed, or Wake before sending a note."}function he(e){const t=A(e);return t==="pat"?{label:"Suggested pat notes",templates:["Soft pat settled Mochi into a calmer loop.","Bond signal ticked upward after a gentle tap.","Comfort pass landed right on time for the next check-in."]}:t==="feed"?{label:"Suggested feed notes",templates:["Refilled snack tray and appetite stabilized.","Quick bite restored energy before the next loop window.","Treat drop landed cleanly and hunger signal eased."]}:t==="wake"?{label:"Suggested wake notes",templates:["Bright nudge reopened the interaction window.","Wake pulse brought Mochi back into active mode.","Gentle prompt resumed the browser buddy loop."]}:null}function We(e,t,n){const a=A(e),i=String(t??"").trim();return n?{label:"Template waiting",detail:"Choose Replace, Append, or Cancel to resolve the current draft.",tone:"pending"}:i?V(a)?{label:`${v(a)} draft ready`,detail:`Will publish with the next ${v(a).toLowerCase()} action.`,tone:"ready"}:{label:"Draft waiting",detail:"Pick Pat, Feed, or Wake to send this note.",tone:"pending"}:V(a)?{label:`${v(a)} draft empty`,detail:"Type a note or pick a template to stage the next action.",tone:"idle"}:{label:"Composer idle",detail:"Select Pat, Feed, or Wake to focus the draft composer.",tone:"idle"}}function Ue(){return`
    <ul class="shortcut-help-list">
      ${G.map((t,n)=>`
      <li class="shortcut-help-item">
        <span class="shortcut-help-key">${s(me(n).label)}</span>
        <span>${s(`Switch timeline to ${v(t)}.`)}</span>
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
  `}function Ge(e){const{refs:t,selectedTimelineFilter:n,pendingTemplateValue:a,isBusy:i=!1,shouldRebuild:c,clearPendingTemplateAction:h,applyTemplateToDraft:u,setTimelineFilter:g,announce:b}=e,{actionNote:m,actionNoteLabel:C,actionNoteHint:d,actionNoteStatus:_,actionNoteStatusLabel:D,actionNoteStatusDetail:R,actionNoteClear:O,composerTemplates:E,composerTemplateActions:y,composerGuide:T}=t,r=Ke(n),z=We(n,m==null?void 0:m.value,a),N=he(n),k=He(n),B=!!(m!=null&&m.value.trim())||!!a;C&&(C.textContent=r.label),m&&(m.placeholder=r.placeholder,m.setAttribute("data-composer-kind",A(n))),d&&(d.textContent=r.hint),_&&_.setAttribute("data-status-tone",z.tone),D&&(D.textContent=z.label),R&&(R.textContent=z.detail),O&&(O.disabled=i||!B),c&&(E&&(N?(E.hidden=!1,E.innerHTML=`
          <p class="composer-templates-label">${s(N.label)}</p>
          <div class="composer-template-list">
            ${N.templates.map(f=>`
                  <button
                    class="composer-template"
                    type="button"
                    data-role="composer-template"
                    data-template-value="${s(f)}"
                  >${s(f)}</button>
                `).join("")}
          </div>
        `,[...E.querySelectorAll('[data-role="composer-template"]')].forEach(f=>{f.addEventListener("click",()=>{var L,F;if(m){const j=f.getAttribute("data-template-value")??"",x=m.value.trim();if(x&&x!==j){e.setPendingTemplateValue(j),e.syncComposerContext(),(L=e.syncLinkedActionButtons)==null||L.call(e),(F=y==null?void 0:y.querySelector('[data-merge-mode="replace"]'))==null||F.focus(),b("Template selected. Choose Replace, Append, or Cancel.");return}m.value=j,m.focus(),h(),e.syncComposerContext(),b(`${v(n)} template inserted into draft.`)}})})):(E.innerHTML="",E.hidden=!0)),y&&(!a||!N?(y.innerHTML="",y.hidden=!0):(y.hidden=!1,y.innerHTML=`
          <p class="composer-template-actions-copy">
            Keep the current draft, append the suggestion, or replace it with:
            <span class="composer-template-preview">${s(a)}</span>
          </p>
          <p class="composer-template-actions-hint">Press Esc to cancel this merge.</p>
          <div class="composer-template-action-row">
            <button class="composer-template-action" type="button" data-role="template-merge-action" data-merge-mode="replace">
              Replace
            </button>
            <button class="composer-template-action" type="button" data-role="template-merge-action" data-merge-mode="append">
              Append
            </button>
            <button class="composer-template-action is-ghost" type="button" data-role="template-merge-action" data-merge-mode="cancel">
              Cancel
            </button>
          </div>
        `,[...y.querySelectorAll('[data-role="template-merge-action"]')].forEach(f=>{f.addEventListener("click",()=>{var F;const L=f.getAttribute("data-merge-mode");if(L==="replace"||L==="append"){u(L);return}h(),e.syncComposerContext(),(F=e.syncLinkedActionButtons)==null||F.call(e),b("Template merge cancelled.")})}))),T&&(k?(T.hidden=!1,T.innerHTML=`
          <p class="composer-guide-copy">${s(k.message)}</p>
          <div class="composer-shortcuts">
            ${k.shortcuts.map(f=>`
                  <button
                    class="composer-shortcut"
                    type="button"
                    data-role="composer-shortcut"
                    data-shortcut-kind="${s(f)}"
                  >${s(v(f))}</button>
                `).join("")}
          </div>
        `,[...T.querySelectorAll('[data-role="composer-shortcut"]')].forEach(f=>{f.addEventListener("click",()=>{const L=A(f.getAttribute("data-shortcut-kind"));g(L,{announcement:`Timeline filter set to ${v(L)}.`}),m==null||m.focus()})})):(T.innerHTML="",T.hidden=!0)))}function Ve(e,t){const n=he(e);return`${e}::${t??""}::${n?n.templates.join("|"):""}`}const Je=[{label:"Energy",value:"Unknown"},{label:"Hunger",value:"Unknown"},{label:"Bond",value:"Unknown"}],Qe=["Local companion loop has not reported any recent signals yet."];function Ye(e,t){const n=e.backendStatus&&typeof e.backendStatus=="object"?e.backendStatus:{},a=t.backendStatus&&typeof t.backendStatus=="object"?t.backendStatus:{};return{degraded:!!(n.degraded||a.degraded||e.degraded||t.degraded),reason:n.reason||a.reason||"",endpoint:n.endpoint||a.endpoint||"",legacyEndpoint:n.legacyEndpoint||a.legacyEndpoint||"",retryable:n.retryable??a.retryable??!0}}function fe(e){var T;const t=e&&typeof e=="object"?e:{},n=t.snapshot&&typeof t.snapshot=="object"?t.snapshot:{},a=t.version==="v2"&&t.companion&&typeof t.companion=="object"?t.companion:t,i=a.mood&&typeof a.mood=="object"?a.mood:{},c=Array.isArray(a.vitals)&&a.vitals.length?a.vitals:Je,h=Array.isArray(a.recentSignals)&&a.recentSignals.length?a.recentSignals:Qe,u=Array.isArray(a.recentInteractions)&&a.recentInteractions.length?a.recentInteractions.map(r=>({kind:_e((r==null?void 0:r.kind)||Oe(r)),title:(r==null?void 0:r.title)||"Companion signal",detail:(r==null?void 0:r.detail)||"No detail published yet.",timestamp:(r==null?void 0:r.timestamp)||"Pending",source:(r==null?void 0:r.source)||"Memory"})):je,g=n.profile&&typeof n.profile=="object"?n.profile:t.profile&&typeof t.profile=="object"?t.profile:{},b=Ye(t,a),m=typeof t.dataSource=="string"&&t.dataSource.trim()||typeof a.dataSource=="string"&&a.dataSource.trim()||(b.degraded?"local-fallback":t.version==="v2"?"backend-v2":"backend"),C=n.relationship&&typeof n.relationship=="object"?n.relationship:t.relationship&&typeof t.relationship=="object"?t.relationship:{},d=n.progress&&typeof n.progress=="object"?n.progress:t.progress&&typeof t.progress=="object"?t.progress:{},_=Array.isArray(n.proactiveSignals)&&n.proactiveSignals.length?n.proactiveSignals.map(r=>({key:(r==null?void 0:r.key)||"signal",label:(r==null?void 0:r.label)||"Signal",detail:(r==null?void 0:r.detail)||"No proactive detail published yet.",dueAt:(r==null?void 0:r.dueAt)||null})):Array.isArray(t.proactiveSignals)&&t.proactiveSignals.length?t.proactiveSignals.map(r=>({key:(r==null?void 0:r.key)||"signal",label:(r==null?void 0:r.label)||"Signal",detail:(r==null?void 0:r.detail)||"No proactive detail published yet.",dueAt:(r==null?void 0:r.dueAt)||null})):[],D=d.stage==="starter"?{title:"Starter ritual",detail:"The companion is still in its first pet-core loop. Feed, Pat, and Wake actions now build persistent relationship and progression state."}:{title:"Stable ritual",detail:"The companion loop is carrying forward pet-core state instead of relying on temporary seed placeholders."},R=u.length,O=((T=u.find(r=>U.includes(r.kind)))==null?void 0:T.kind)||u[0].kind,E=v(O),y=[{label:"Connection",value:b.degraded?"Degraded":"Live link",detail:b.degraded?"Running with a labeled degraded backend snapshot.":`Reading ${t.version==="v2"?"v2 companion":"runtime"} state from the active surface.`,tone:b.degraded?"warning":"cool"},{label:"Bond arc",value:C.level||i.label||"Settling",detail:C.note||i.note||"Relationship state has not been published yet.",tone:"warm"},{label:"Next ritual",value:d.nextMilestone||D.title,detail:D.detail,tone:"neutral"},{label:"Timeline",value:`${R} ${R===1?"entry":"entries"}`,detail:`${E} is the most visible recent interaction lane.`,tone:"cool"}];return{version:t.version||"legacy",petName:a.petName||"Companion",statusLine:a.statusLine||"Waiting for the first local update.",loopMode:a.loopMode||"Companion seed state",lastCheckIn:a.lastCheckIn||"Pending",adapterLabel:a.adapterLabel||"Seed state adapter",loopHint:a.loopHint||"The browser companion can stay expressive while the runtime surface evolves.",mood:{label:i.label||"Settling",note:i.note||"No mood note has been published yet."},memoryTitle:a.memoryTitle||"Memory summary",memorySummary:a.memorySummary||"No memory summary is available yet. The surface still keeps a readable ritual rhythm.",relationship:{level:C.level||"Unknown",note:C.note||"Relationship state has not been published yet."},progress:{stage:d.stage||"legacy",progressLabel:d.progressLabel||"Legacy loop",nextMilestone:d.nextMilestone||null},profile:{species:g.species||null,archetype:g.archetype||null},degraded:b.degraded,dataSource:m,dataSourceLabel:m==="local-fallback"?"Degraded backend snapshot":m,backendStatus:b,retryGuidance:"Use Refresh mood after the backend companion endpoint recovers.",proactiveSignals:_,onboarding:D,vitals:c,recentSignals:h,recentInteractions:u,highlightCards:y}}function Ze(e){const t=String(e??"").trim().match(/^(\d{1,3})%$/);if(!t)return null;const n=Number.parseInt(t[1],10);return Number.isFinite(n)?Math.max(0,Math.min(100,n)):null}function Xe(e){const t=String(e??"").trim().toLowerCase();return t.includes("play")||t.includes("joy")||t.includes("happy")||t.includes("bright")?"playful":t.includes("calm")||t.includes("cozy")||t.includes("rest")||t.includes("settl")?"calm":t.includes("sleep")||t.includes("tired")||t.includes("low")?"sleepy":"curious"}function et(e){return e.map(t=>{const n=t.label||"State",a=t.value||"Unknown",i=Ze(a),c=i!==null?`<div class="metric-meter" aria-hidden="true"><span class="metric-meter-fill" style="width:${i}%"></span></div>`:"";return`
        <article class="metric-card">
          <span class="metric-label">${s(n)}</span>
          <strong class="metric-value">${s(a)}</strong>
          ${c}
        </article>
      `}).join("")}function tt(e){return e.map(t=>`<li class="signal-item">${s(t)}</li>`).join("")}function at(e){return e.length?e.map(t=>{const n=t.dueAt?` <span class="signal-time">${s(t.dueAt)}</span>`:"";return`<li class="signal-item"><strong>${s(t.label)}</strong>: ${s(t.detail)}${n}</li>`}).join(""):'<li class="signal-item">No proactive rituals are scheduled yet.</li>'}function nt(e){const t=e.reduce((n,a)=>(n.all+=1,n[a.kind]=(n[a.kind]||0)+1,n),{all:0,pat:0,feed:0,wake:0,signal:0,fallback:0});return G.map(n=>({kind:n,label:v(n),count:t[n]||0}))}function ot(e,t){return nt(e).map((n,a)=>{const i=me(a);return`
        <button
          class="timeline-filter${n.kind===t?" is-active":""}"
          type="button"
          data-role="timeline-filter"
          data-filter-kind="${s(n.kind)}"
          data-filter-shortcut="${s(i.key)}"
          aria-pressed="${n.kind===t?"true":"false"}"
        >
          <span>${s(n.label)}</span>
          <span class="timeline-filter-shortcut" aria-hidden="true">${s(i.label)}</span>
          <span class="timeline-filter-count">${s(n.count)}</span>
        </button>
      `}).join("")}function ge(e,t){const n=A(t),a=n==="all"?e:e.filter(i=>i.kind===n);if(a.length===0){const i=v(n).toLowerCase();return`
      <div class="timeline-empty" data-role="timeline-empty">
        <p class="timeline-empty-title">No ${s(i)} interactions yet.</p>
        <p class="timeline-empty-hint">
          Use Pat, Feed, or Wake above—or switch back to All—to log the next companion moment.
        </p>
      </div>
    `}return a.map(i=>{const c=Re(i.timestamp),h=v(i.kind);return`
        <article class="interaction-card interaction-card-${s(i.kind)}">
          <div class="interaction-head">
            <div class="interaction-body">
              <h3 class="interaction-title">${s(i.title)}</h3>
              <p class="interaction-detail">${s(i.detail)}</p>
            </div>
            <div class="interaction-meta">
              <span class="interaction-kind interaction-kind-${s(i.kind)}">${s(h)}</span>
              <span class="interaction-source" title="${s(i.source)}">${s(i.source)}</span>
            </div>
          </div>
          <time
            class="interaction-time"
            ${c.machine?`datetime="${s(c.machine)}"`:""}
            ${c.exact?`title="${s(c.exact)}"`:""}
          >${s(c.label)}</time>
        </article>
      `}).join("")}function it(e){if(!e.degraded)return"";const t=[e.backendStatus.endpoint,e.backendStatus.legacyEndpoint].filter(Boolean).join(" -> ");return`
    <section class="panel panel-degraded" role="status">
      <p class="section-label">Degraded mode</p>
      <h2>Backend companion state unavailable</h2>
      <p class="panel-copy">
        Showing a labeled degraded backend snapshot so the surface remains explorable without pretending the backend is healthy.
      </p>
      <ul class="signal-list">
        <li class="signal-item"><strong>Surface source:</strong> ${s(e.dataSourceLabel)}</li>
        <li class="signal-item"><strong>Backend error:</strong> ${s(e.backendStatus.reason||"backend_unavailable")}</li>
        ${t?`<li class="signal-item"><strong>Attempted endpoints:</strong> ${s(t)}</li>`:""}
        <li class="signal-item"><strong>Retry:</strong> ${s(e.retryGuidance)}</li>
      </ul>
    </section>
  `}function st(e){return e.map(t=>`
        <article class="hero-highlight hero-highlight-${s(t.tone)}">
          <span class="hero-highlight-label">${s(t.label)}</span>
          <strong class="hero-highlight-value">${s(t.value)}</strong>
          <p class="hero-highlight-detail">${s(t.detail)}</p>
        </article>
      `).join("")}function lt(e,t="all",n=null){const a=fe(e),i=A(t),c=Xe(a.mood.label),h=n!=null&&n.action?` is-reacting is-reacting-${s(n.action)}`:"",u=n!=null&&n.label?`<span class="pet-reaction-badge" data-role="pet-reaction">${s(n.label)}</span>`:"";return`
    ${it(a)}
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
          ${st(a.highlightCards)}
        </div>
      </section>

      <section class="panel panel-pet" aria-labelledby="companion-name">
        <div class="pet-avatar-stage">
          <button
            class="pet-avatar${h}"
            type="button"
            data-role="avatar-pat"
            data-mood="${s(c)}"
            data-degraded="${a.degraded?"true":"false"}"
            aria-label="Send a quick pat to ${s(a.petName)}"
            title="Click to pat ${s(a.petName)}"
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
          <h2 id="companion-name">${s(a.petName)}</h2>
          <p class="status-line">${s(a.statusLine)}</p>
          <dl class="meta-list">
            <div>
              <dt>Loop mode</dt>
              <dd>${s(a.loopMode)}</dd>
            </div>
            <div>
              <dt>Last check-in</dt>
              <dd>${s(a.lastCheckIn)}</dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>${s([a.profile.species,a.profile.archetype].filter(Boolean).join(" · ")||"Companion profile")}</dd>
            </div>
            <div>
              <dt>Connection</dt>
              <dd>${s(a.dataSourceLabel)}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section class="panel panel-mood" aria-labelledby="mood-heading">
        <p class="section-label">Mood</p>
        <h2 id="mood-heading">${s(a.mood.label)}</h2>
        <p class="panel-copy">${s(a.mood.note)}</p>
        <p class="hint-text">${s(a.loopHint)}</p>
      </section>

      <section class="panel panel-arc" aria-labelledby="arc-heading">
        <p class="section-label">Pet arc</p>
        <h2 id="arc-heading">${s(a.relationship.level)}</h2>
        <p class="panel-copy">${s(a.relationship.note)}</p>
        <ul class="signal-list">
          <li class="signal-item"><strong>Stage:</strong> ${s(a.progress.progressLabel)}</li>
          <li class="signal-item"><strong>Ritual:</strong> ${s(a.onboarding.title)}</li>
          <li class="signal-item">${s(a.onboarding.detail)}</li>
          ${a.progress.nextMilestone?`<li class="signal-item"><strong>Next milestone:</strong> ${s(a.progress.nextMilestone)}</li>`:""}
        </ul>
      </section>

      <section class="panel panel-memory" aria-labelledby="memory-heading">
        <p class="section-label">Memory summary</p>
        <h2 id="memory-heading">${s(a.memoryTitle)}</h2>
        <p class="panel-copy">${s(a.memorySummary)}</p>
        <ul class="signal-list">
          ${tt(a.recentSignals)}
        </ul>
      </section>

      <section class="panel panel-rituals" aria-labelledby="ritual-heading">
        <p class="section-label">Active rituals</p>
        <h2 id="ritual-heading">Proactive signals</h2>
        <ul class="signal-list">
          ${at(a.proactiveSignals)}
        </ul>
      </section>

      <section class="panel panel-history" aria-labelledby="timeline-heading">
        <p class="section-label">Recent interactions</p>
        <h2 id="timeline-heading">Companion timeline</h2>
        <div class="timeline-filter-bar" data-role="timeline-filter-bar">
          ${ot(a.recentInteractions,i)}
        </div>
        <div class="interaction-list" data-role="interaction-list">
          ${ge(a.recentInteractions,i)}
        </div>
      </section>

      <section class="panel panel-wide" aria-labelledby="widgets-heading">
        <p class="section-label">State widgets</p>
        <h2 id="widgets-heading">Pet loop snapshot</h2>
        <div class="metric-grid">
          ${et(a.vitals)}
        </div>
      </section>
    </div>
  `}function rt(e,t){const n=t instanceof Error&&t.message?t.message:"Unknown adapter error",a=n.includes("401")||n.includes("403")?"Sign in through the Admin console or provide a valid admin session to publish actions.":"Your draft note was preserved so you can retry once the companion backend responds.";return`
    <div class="action-error-copy">
      <p class="action-error-title">${s(e)} action could not be sent</p>
      <p class="action-error-detail">${s(a)} <code class="action-error-code">${s(n)}</code></p>
    </div>
    <div class="action-error-controls">
      <button class="action-error-button is-primary" type="button" data-role="action-error-retry">Retry ${s(e)}</button>
      <button class="action-error-button" type="button" data-role="action-error-dismiss">Dismiss</button>
    </div>
  `}function pe(e){const t=e instanceof Error?e.message:"Unknown adapter error";return`
    <section class="panel panel-error" role="alert">
      <p class="section-label">Adapter state</p>
      <h2>Companion unavailable</h2>
      <p class="panel-copy">${s(t)}</p>
      <p class="hint-text">The surface stays bootable even when the local adapter cannot provide state.</p>
    </section>
  `}function ct(){return`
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
  `}function dt(){return`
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
            ${Ue()}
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
        ${ct()}
      </section>
    </main>
  `}const Z=Symbol("petCompanionCleanup"),pt={pat:"Happy purr!",feed:"Snack enjoyed!",wake:"Perked right up!"};async function ut(e,{adapter:t=oe()}={}){if(!e)throw new Error("A target element is required to render the pet companion surface.");typeof e[Z]=="function"&&e[Z](),e.innerHTML=dt();const n=e.ownerDocument,a=e.querySelector('[data-role="content"]'),i=e.querySelector('[data-role="action-error"]'),c=e.querySelector('[data-action="refresh"]'),h=e.querySelector('[data-role="adapter-status"]'),u=e.querySelector('[data-role="shortcut-help-toggle"]'),g=e.querySelector('[data-role="shortcut-help"]'),b=e.querySelector('[data-role="shortcut-help-title"]'),m=e.querySelector('[data-role="shortcut-help-close"]'),C=e.querySelector('[data-role="live-region"]'),d=e.querySelector('[data-role="action-note"]'),_=e.querySelector('[data-role="action-note-label"]'),D=e.querySelector('[data-role="action-note-hint"]'),R=e.querySelector('[data-role="action-note-status"]'),O=e.querySelector('[data-role="action-note-status-label"]'),E=e.querySelector('[data-role="action-note-status-detail"]'),y=e.querySelector('[data-role="action-note-clear"]'),T=e.querySelector('[data-role="composer-templates"]'),r=e.querySelector('[data-role="composer-template-actions"]'),z=e.querySelector('[data-role="composer-guide"]'),N=[...e.querySelectorAll('[data-role="action-buttons"] [data-action]')];let k="all",B=null,$=null,f=!1,L="",F=!1,j=null,x=null,ie=null;function K(o,{degraded:l=!1}={}){h&&(h.textContent=o,h.classList.toggle("is-degraded",l))}function X(){i&&(i.innerHTML="",i.hidden=!0)}function be(o,l){var p,S;if(!i||!B){a.innerHTML=pe(l);return}i.innerHTML=rt(v(o),l),i.hidden=!1,(p=i.querySelector('[data-role="action-error-retry"]'))==null||p.addEventListener("click",()=>{Q(o)}),(S=i.querySelector('[data-role="action-error-dismiss"]'))==null||S.addEventListener("click",()=>{X(),d==null||d.focus()})}function ve(o){return!!(o&&typeof o=="object"&&"tagName"in o&&["INPUT","TEXTAREA","SELECT"].includes(String(o.tagName).toUpperCase()))}function ye(o){return!o||typeof o!="object"||!("closest"in o)?null:o.closest('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]')}function I(){const o=!!$;N.forEach(l=>{const S=l.getAttribute("data-action")===k;l.classList.toggle("is-linked",S),l.classList.toggle("is-merge-blocked",o),l.setAttribute("data-filter-linked",S?"true":"false"),o?l.setAttribute("aria-disabled","true"):l.removeAttribute("aria-disabled")})}function w(o){const l=String(o??"").trim();!C||!l||(L===l&&(C.textContent=""),L=l,C.textContent=l)}function se(){u&&(u.setAttribute("aria-expanded",f?"true":"false"),u.classList.toggle("is-active",f)),g&&(g.hidden=!f)}function ke(o=!1){const l=[b,m].filter(Boolean),p=o?l[l.length-1]:l[0];p==null||p.focus()}function W(o,l,{moveFocus:p=!1}={}){f=o,se(),p&&(o?b==null||b.focus():u==null||u.focus()),w(l)}function Se(o){return!!(o&&(g!=null&&g.contains(o)||u!=null&&u.contains(o)))}function $e(){const o=a==null?void 0:a.querySelector('[data-role="interaction-list"]'),l=a==null?void 0:a.querySelector('[data-role="timeline-filter-bar"]');return!B||!o||!l?!1:([...l.querySelectorAll('[data-role="timeline-filter"]')].forEach(S=>{const M=S.getAttribute("data-filter-kind")===k;S.classList.toggle("is-active",M),S.setAttribute("aria-pressed",M?"true":"false")}),o.innerHTML=ge(B.recentInteractions,k),I(),P(),!0)}function ee(o,{announcement:l}={}){const p=A(o);p!==k&&(q(),k=p,$e()||ce(),w(l))}function q(){$=null}function we(){d.value="",d.focus(),q(),I(),P(),w("Draft cleared.")}function Ae(o){if(!$)return;const l=d.value.trim();o==="append"&&l?d.value=`${l}
${$}`:d.value=$,d.focus(),q(),I(),P(),w(`${v(k)} template ${o==="append"?"appended to":"replaced"} draft.`)}function Le(o){$=o}const Ce={actionNote:d,actionNoteLabel:_,actionNoteHint:D,actionNoteStatus:R,actionNoteStatusLabel:O,actionNoteStatusDetail:E,actionNoteClear:y,composerTemplates:T,composerTemplateActions:r,composerGuide:z};function P(o=!0){const l=Ve(k,$),p=o||l!==ie;ie=l,Ge({refs:Ce,selectedTimelineFilter:k,pendingTemplateValue:$,isBusy:F,shouldRebuild:p,clearPendingTemplateAction:q,applyTemplateToDraft:Ae,setPendingTemplateValue:Le,setTimelineFilter:ee,syncLinkedActionButtons:I,announce:w,syncComposerContext:P})}function J(o){F=o,c.disabled=o,N.forEach(p=>{p.disabled=o}),d&&(d.disabled=o),y&&(y.disabled=o||!(d!=null&&d.value.trim())&&!$),e.querySelectorAll('[data-role="composer-template"], [data-role="template-merge-action"], [data-role="composer-shortcut"], [data-role="timeline-filter"], [data-role="avatar-pat"]').forEach(p=>{p.disabled=o})}function Te(o){x&&clearTimeout(x),j={action:o,label:pt[o]||"Noted!"},x=setTimeout(()=>{var l,p;j=null,x=null,(l=a==null?void 0:a.querySelector('[data-role="avatar-pat"]'))==null||l.classList.remove("is-reacting",`is-reacting-${o}`),(p=a==null?void 0:a.querySelector('[data-role="pet-reaction"]'))==null||p.remove()},2400)}d==null||d.addEventListener("input",()=>{$&&(q(),I()),P(!1)}),y==null||y.addEventListener("click",()=>{we()}),u==null||u.addEventListener("click",()=>{W(!f,`Shortcut help ${f?"closed":"opened"}.`,{moveFocus:!0})}),m==null||m.addEventListener("click",()=>{W(!1,"Shortcut help closed.",{moveFocus:!0})});function le(o){if(!f||Se(o.target))return;const l=ye(o.target),p=!!(g!=null&&g.contains(n.activeElement));W(!1,"Shortcut help closed.",{moveFocus:!l&&p})}function re(o){var S;if(o.key==="Escape"&&$){o.preventDefault(),q(),I(),P(),w("Template merge cancelled.");return}if(o.key==="Escape"&&f){o.preventDefault(),W(!1,"Shortcut help closed.",{moveFocus:!0});return}if(o.key==="Tab"&&f){const M=[b,m].filter(Boolean);if(!M.length)return;const Ee=e.ownerDocument.activeElement,te=M.indexOf(Ee);if(te===-1){o.preventDefault(),ke(o.shiftKey);return}const xe=o.shiftKey?(te-1+M.length)%M.length:(te+1)%M.length;o.preventDefault(),(S=M[xe])==null||S.focus();return}if(o.key==="?"&&!ve(o.target)){o.preventDefault(),W(!f,`Shortcut help ${f?"closed":"opened"}.`,{moveFocus:!0});return}if(!o.altKey||o.ctrlKey||o.metaKey||o.shiftKey)return;const l=Number.parseInt(o.key,10)-1;if(Number.isNaN(l)||l<0||l>=G.length)return;o.preventDefault();const p=G[l];ee(p,{announcement:`Timeline filter set to ${v(p)}.`})}n.addEventListener("click",le),n.addEventListener("keydown",re);async function Q(o){var p;if(!o)return;if($){w("Resolve template merge before sending."),(p=r==null?void 0:r.querySelector('[data-merge-mode="replace"]'))==null||p.focus();return}if(typeof t.performAction!="function"){K("Adapter: action unavailable"),w(`${v(o)} action is unavailable in the current adapter.`);return}const l=typeof(d==null?void 0:d.value)=="string"?d.value.trim():"";X(),J(!0),K(`Adapter: sending ${o}`),w(`Sending ${v(o)} action.`);try{await t.performAction(o,l||void 0),q(),k=A(o),d&&(d.value=""),Te(o),await Y(),w(`${v(o)} action sent.`)}catch(S){be(o,S),K("Adapter: action failed",{degraded:!0}),J(!1),w(`${v(o)} action failed.`)}}d==null||d.addEventListener("keydown",o=>{if(o.key==="Escape"&&$){o.preventDefault(),q(),I(),P(),w("Template merge cancelled.");return}if(o.key==="Enter"&&(o.ctrlKey||o.metaKey)&&!V(k)){o.preventDefault(),w(ze(k));return}o.key==="Enter"&&(o.ctrlKey||o.metaKey)&&V(k)&&(o.preventDefault(),Q(k))});function ce(){var l;if(!B){I(),P();return}a.innerHTML=lt(B,k,j),I(),P(),[...a.querySelectorAll('[data-role="timeline-filter"]')].forEach(p=>{p.addEventListener("click",()=>{const S=A(p.getAttribute("data-filter-kind"));ee(S,{announcement:`Timeline filter set to ${v(S)}.`})})}),(l=a.querySelector('[data-role="avatar-pat"]'))==null||l.addEventListener("click",()=>{Q("pat")})}async function Y(){X(),J(!0),c.textContent="Refreshing...",K("Adapter: syncing companion state");try{const o=await t.getCompanionState(),l=fe(o);B=l,ce(),K(`Adapter: ${l.adapterLabel}`,{degraded:l.degraded})}catch(o){B=null,a.innerHTML=pe(o),K("Adapter: degraded",{degraded:!0}),w("Companion state unavailable.")}finally{J(!1),c.textContent="Refresh mood"}}for(const o of N)o.addEventListener("click",async()=>{const l=o.getAttribute("data-action");await Q(l)});c.addEventListener("click",()=>{Y()});function de(){x&&(clearTimeout(x),x=null),n.removeEventListener("click",le),n.removeEventListener("keydown",re),delete e[Z]}return e[Z]=de,I(),se(),P(),await Y(),{destroy:de,reload:Y}}const ne=document.getElementById("app");ne&&ut(ne,{adapter:qe()}).catch(e=>{const t=s(e instanceof Error?e.message:"Unknown startup error");ne.innerHTML=`
      <main class="companion-shell" data-surface="pet-companion">
        <section class="panel panel-error">
          <p class="section-label">Bootstrap error</p>
          <h1>Surface failed to start</h1>
          <p class="panel-copy">${t}</p>
        </section>
      </main>
    `});
