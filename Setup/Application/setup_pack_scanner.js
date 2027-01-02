// Pack and Trailer Loading share the same server-side placement evidence.
function placementWarnings(unit,code){
  return (unit.holds||[]).map(h=>'<p>DISP:'+Number(h.id)+(h.container?
    ' · Previously scanned on '+code(Number(h.container))+'. Scan here when physically present to clear the earlier scan automatically.':
    ' · Removed from a container. Rescan here.')+'</p>').join('');
}

// #423 Zebra/HID readers send keystrokes. Capture them only in the active
// scanning dialog, even after a tap on its heading, manifest or buttons.
// Resolve the input on each key because Pack can redraw it between scans.
function captureDialogLabel(dialog,selector,accept){
  function capture(e){
    if(!dialog.open || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey)return;
    if(e.target!==document.body && !dialog.contains(e.target))return;
    const input=dialog.querySelector(selector);
    if(!input || input.disabled || !input.getClientRects().length)return;
    const focused=e.target===input;
    if(!focused && (e.target.isContentEditable || e.target.closest('input,textarea,select,[contenteditable]')))return;
    if(e.key==='Enter' || e.key==='Tab'){
      const raw=input.value.trim();
      if(!raw)return; // Preserve ordinary keyboard navigation and button activation.
      e.preventDefault();
      e.stopImmediatePropagation();
      input.value='';
      accept(raw);
      return;
    }
    // Let the browser edit a focused input normally. Otherwise route the
    // first character explicitly so the leading D, C or URL prefix survives.
    if(focused || e.key.length!==1 || e.key===' ')return;
    e.preventDefault();
    e.stopImmediatePropagation();
    input.value+=e.key;
    input.focus({preventScroll:true});
    input.setSelectionRange(input.value.length,input.value.length);
  }
  document.addEventListener('keydown',capture,true);
  dialog.addEventListener('close',()=>document.removeEventListener('keydown',capture,true),{once:true});
}

// GAL 2027-01-01 #512: camera input shares the physical label callback.
// Keep video outside fields so successful writes do not destroy the stream.
function packingCamera(session,accept){
  const {dialog,fields,error,current}=session;
  const panel=document.createElement('section');
  const button=document.createElement('button');
  button.type='button';button.textContent='Scan with camera';
  const video=document.createElement('video');
  video.muted=true;video.playsInline=true;video.hidden=true;video.style.width='100%';
  panel.append(button,video);
  fields.before(panel);
  let stream=null, generation=0, starting=false;
  function stop(){
    generation++;starting=false;
    stream?.getTracks().forEach(t=>t.stop());stream=null;
    video.srcObject=null;video.hidden=true;button.textContent='Scan with camera';
  }
  session.stopVideo=stop;
  dialog.addEventListener('close',()=>{stop();panel.remove();},{once:true});
  async function start(){
    if (starting||stream){stop();return;}
    if(!window.BarcodeDetector||!navigator.mediaDevices?.getUserMedia){
      error.textContent='Camera barcode detection is unavailable on this browser. Use a compatible camera browser or handheld scanner.';
      return;
    }
    if(!current())return;
    starting=true;
    const token=++generation;
    button.textContent='Starting camera…';
    try {
      const formats=await window.BarcodeDetector.getSupportedFormats();
      if(!formats.includes('qr_code'))throw new Error('QR detection is not supported');
      const detector=new window.BarcodeDetector({formats:['qr_code']});
      const acquired=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
      if(token!==generation||!current()){acquired.getTracks().forEach(t=>t.stop());return;}
      stream=acquired;starting=false;video.srcObject=stream;video.hidden=false;
      button.textContent='Stop camera';
      await video.play();
      let previous='';
      while(token===generation&&current()&&stream){
        const input=fields.querySelector('[data-scan]');
        if(!input||input.disabled){
          if(!session.busy)break;
        }else if(!session.busy){
          const [result]=await detector.detect(video);
          if(token!==generation||!current())break;
          const raw=String(result?.rawValue||'');
          if(raw&&raw!==previous){accept(raw);previous=raw;}
          else if(!raw)previous='';
        }
        await new Promise(resolve=>setTimeout(resolve,150));
      }
    }catch(err){
      if(token===generation&&current())error.textContent='Camera unavailable · '+err.message;
    }finally{if(token===generation)stop();}
  }
  button.onclick=()=>void start();
  return {start,stop};
}

// A missing display is counted once. Neither a name prefix nor a second
// scheduled task proves where an unmapped display should be collected.
function packingStops(unit,task,tasks,confirmed,esc,code,physicalPack=false){
  const scheduled=new Set(unit.scheduled_stages || tasks.filter(t=>t.scheduled &&
    t.units?.some(u=>u.container_id===unit.container_id)).map(t=>t.stage_id));
  const groups=new Map(),unknown=[];
  for(const d of unit.expected){
    const packGroup=(unit.pack_groups||[]).find(g=>g.display_ids.includes(d.id));
    const stages=unit.pack_groups?.length?(packGroup?[packGroup]:[]):d.stages;
    if(stages?.length!==1){
      if(!confirmed(d.id))unknown.push('DISP:'+d.id);
      continue;
    }
    const s=stages[0];
    if(!groups.has(s.stage_id))groups.set(s.stage_id,{
      name:s.stage_name,here:s.stage_id===task?.stage_id,
      recorded:unit.recorded_stage_id!=null && s.stage_id===unit.recorded_stage_id,
      scheduled:scheduled.has(s.stage_id),done:0,total:0
    });
    const group=groups.get(s.stage_id);
    group.total++;
    if(confirmed(d.id))group.done++;
  }
  const rows=[...groups.values()].sort((a,b)=>Number(a.done===a.total)-Number(b.done===b.total)||Number(b.recorded)-Number(a.recorded)||Number(b.here)-Number(a.here)||a.name.localeCompare(b.name));
  const pending=rows.filter(g=>g.done<g.total);
  const other=pending.filter(g=>!g.here);
  const here=pending.find(g=>g.here);
  const recorded=pending.find(g=>g.recorded);
  const available=other.filter(g=>g.scheduled);
  const remaining=unit.expected.filter(d=>!confirmed(d.id)).length;
  const wrong=unit.seen.some(id=>!unit.expected.some(d=>d.id===id));
  let title,detail;
  if(wrong||unit.issue||unit.blocked){
    title='Hold · resolve the packing problem';
    detail='Resume Pack and clear the warning or contact the Captain.';
  }else if(!remaining){
    title=unit.accurate?'No more packing stops':'Hold · check the manifest';
    detail=unit.accurate?'Tap End check, then have the Captain release for pickup.':'Ask the Captain before moving this container.';
  }else if(task&&recorded&&!recorded.here){
    title=(recorded.total-recorded.done)+' left at '+recorded.name;
    detail='Keep scanning displays packed here. Saved scans stay with the container.';
  }else if(here){
    title=other.length?'More stops after this Stage':unknown.length?'Finish this Stage first':'No other stops · finish here';
    detail=(here.total-here.done)+' still needed at '+here.name+'.'+
      (unit.recorded_stage_id!=null&&!here.recorded?' Record the next location in Takedown before resuming there.':' Resume Pack here.');
  }else if(!task&&recorded){
    title='Packing incomplete · '+pending.length+(pending.length===1?' location remaining':' locations remaining');
    detail=recorded.scheduled?'If the container is still at '+recorded.name+', resume Pack there.':
      physicalPack?'Continue checking the physical contents here. Confirm actual pickup Stage before release.':'The last recorded Stage is unscheduled. Check with the Captain before packing.';
  }else if(available.length){
    title=available.length===1?'Next stop · '+available[0].name:'Packing incomplete · '+pending.length+' locations remaining';
    detail='At the next Stage, record '+code(unit.container_id)+' in Takedown. Switch back to Pack and rescan the container.';
  }else if(other.length){
    title=physicalPack?'Packing Stages · unscheduled':'More stops · none scheduled';
    detail=physicalPack?'Check the actual contents. Confirm the next Stage with the Captain.':'Set aside and ask the Captain to schedule the remaining work.';
  }else{
    title='Next stop unknown';
    detail='Ask the Captain to confirm the pickup Stage before moving.';
  }
  if(unit.state==='CHECKED'&&unit.accurate)detail='Captain · open Pack to select the pickup Stage and release.';
  else if(!task&&unit.accurate&&!physicalPack)detail='Choose an assignment to finish the check or review the release.';
  // A text label keeps the location recognizable without relying on color.
  const summary=rows.map(g=>{
    const status=g.done===g.total?'Complete':(g.total-g.done)+' left · '+
      (g.here?'Selected assignment':g.scheduled?'Scheduled':'Unscheduled');
    const line=esc(g.name)+' · '+g.done+'/'+g.total+' · '+status;
    return g.recorded
      ? `<div data-recorded-stage style="margin:.35rem 0;padding:.55rem;background:#d9f3ff;color:#102e45;border-left:5px solid #1688b4"><strong>Last recorded Stage</strong><br>${line}</div>`
      : `<div style="padding:.35rem 0">${line}</div>`;
  }).join('');
  const warning=unknown.length?`<p>Stage unclear · ${unknown.join(', ')}. Check with the Captain.</p>`:'';
  return {title,groups,remaining,html:`<section data-stops style="padding:12px;border:2px solid #6494b0;margin:.6rem 0">
    <div style="font-weight:bold;padding:8px;background:#ffe1a6;color:#402300;margin-bottom:8px">${esc(code(unit.container_id))} · Not ready for pickup · ${unit.expected.length-remaining} of ${unit.expected.length} packed</div>
    <strong style="font-size:1.15rem">${esc(title)}</strong><p>${esc(detail)}</p>${summary}${warning}</section>`};
}

// #504. The approved trailer uses the same unique Stage groups as Setup.
// These are physical confirmations, not synthetic per-Display scans.
function packingGroupControls(unit,confirmed,esc,enabled,disabledReason){
  const groups=unit.pack_groups||[];
  if(!groups.length)return '';
  return `<section data-pack-groups style="border:2px solid #6494b0;padding:12px;margin:.6rem 0">
    <h3>Load Stage groups · ${groups.length} groups</h3>${!enabled?'<p><strong>'+esc(disabledReason||'Scan the trailer first to enable group confirmation (assigned Captain or Manager).')+'</strong></p>':''}<p>Select only groups physically loaded in full on this trailer.
    Expand to check the Display names. Scan loose or uncertain Displays individually.</p>
    ${enabled?'<button type="button" class="secondary" data-select-groups>Select all remaining groups</button>':''}
    ${groups.map(g=>{
      const done=g.display_ids.filter(confirmed).length;
      const blocked=(unit.holds||[]).some(h=>g.display_ids.includes(h.id));
      const selectable=enabled&&!blocked&&done<g.display_ids.length;
      return `<div style="padding:.4rem 0;border-bottom:1px solid currentColor">
        <label style="display:flex;align-items:center;gap:.6rem;padding:.5rem 0">
          ${selectable?`<input type="checkbox" style="width:24px;height:24px" data-group-stage="${g.stage_id}">`:''}
          <strong>${esc(g.stage_name)} · ${done}/${g.display_ids.length} confirmed
            ${done===g.display_ids.length?' · Complete':blocked?' · Individual rescan required':''}</strong>
        </label><details><summary>Show Displays</summary>
          ${g.display_ids.map(id=>{const d=unit.expected.find(x=>x.id===id);
            return '<div>'+ (confirmed(id)?'✓':'Missing') +' · Display '+id+' · '+esc(d?.name||'Unknown')+'</div>';}).join('')}
        </details></div>`;
    }).join('')}
    ${enabled?'<button type="button" style="min-height:56px;margin-top:.6rem" data-confirm-groups>Confirm selected groups loaded</button>':''}</section>`;
}

// #423 Shared by Perform Work and Record Location. One ordered queue per check.
function openPackingScanner(taskId,id,session){
    const {dialog,fields,error,get,getBoard,manager,access,canWrite,esc,code,unitText,
           current,year,tdFieldSave,load,render}=session;

    const physicalPack=Boolean(session.physicalPack);
    const selectedTask=()=>physicalPack?session.context:getBoard().tasks.find(t=>t.task_id===taskId);
    let scanned=false,queue=[],inFlight,unconfirmed=false;
    dialog.classList.add('td-scanning');
    get('[data-close]').textContent='Cancel';
    const heading=get('dialog h2');
    const assignment=heading.textContent;
    heading.textContent='Check Packing · '+assignment;
    // Physical location comes from the latest park observation. A scheduled
    // task is only the work assignment, even if there is just one choice.
    function recordedName(u){
      if(u.recorded_stage_id==null)return '';
      return (getBoard().stages||[]).find(s=>s.stage_id===u.recorded_stage_id)?.stage_name
        || getBoard().tasks.find(a=>a.stage_id===u.recorded_stage_id)?.stage_name || '';
    }
    const scanInput=label=>`<label class="td-scan-prompt">${label}<input data-scan autocomplete="off" autocapitalize="off" inputmode="none" enterkeyhint="done"></label>`;
    // Start at the task when no row was selected. Never infer the unit from a Display.
    const hint='<small>Online scanner · Cancel keeps saved scans and exits without changing release status.</small>';
    const action=(a,name)=>`<button type="button" data-command="${a}">${name}</button>`;
    // Let the operator release at the assigned Stage with one tap. A shared unit
    // may have moved between stops, so explicitly choose its actual pickup Stage.
    function pickupControls(t,stops,u){
      const stages=[...new Set([t.stage_name,...stops,...(getBoard().stages||[]).map(s=>s.stage_name)].filter(Boolean))];
      const choose=stops.length>1||!t.stage_name||
        (u.recorded_stage_id!=null && u.recorded_stage_id!==t.stage_id);
      return `<label style="display:block;margin-top:1rem"><strong>Pickup Stage</strong>
        <select data-pickup-stage style="display:block;width:100%;max-width:100%;min-height:56px;font-size:1.1rem;margin:.4rem 0">
          ${choose?'<option value="">Choose the pickup Stage</option>':''}
          ${stages.map(name=>`<option value="${esc(name)}">${esc(name)}</option>`).join('')}
        </select></label>
        <details><summary style="padding:.8rem 0">Add pickup details (optional)</summary>
          <label>Landmark or specific spot<input data-pickup-detail maxlength="250"></label>
        </details>
        <button type="button" data-command="READY" style="min-height:56px;width:100%;font-size:1.1rem"
          ${choose?'disabled':''}>Ready for pickup</button>`;
    }
    let handoff;
    function paint(){
      const t=selectedTask();
      if(!id){
        fields.innerHTML=scanInput('Scan the Container or Kit first')+hint+
          t.units.filter(u=>u.container_id).map(u=>`<p>${code(u.container_id)} · ${esc(u.description)} · ${unitText(u)}${u.pack_groups?.length?' · Load by Stage group ('+u.pack_groups.length+' groups)':''}</p>`).join('');
        get('[data-scan]').focus();
        return;
      }
      const u=t?.units?.find(u=>u.container_id===id);
      if(!u){fields.textContent='Assignment changed. Refresh.';return;}
      const recorded=recordedName(u);
      heading.textContent='Check Packing · '+code(id)+' · Last recorded Stage · '+(recorded||'Unknown');
      if(physicalPack && (u.trailer_loaded || u.workshop_received)){ fields.textContent=code(id)+' · Already loaded or received. Review the physical unit.';return; }
      if(u.trailer_loaded && u.state!=='READY'){
        fields.textContent=code(id)+' · '+u.description+(u.unverified_load?' · Inventory review required':' · Verified on trailer')+
          (u.workshop_received?' · Received at Workshop':' · Awaiting Workshop receipt');
        return;
      }
      const authorized=physicalPack?(manager||Boolean(access.captain_person_id)):manager||Boolean(t.captain_person_id && t.captain_person_id===access.captain_person_id);
      const stops=[...new Set(getBoard().tasks.filter(a=>a.scheduled &&
        a.units?.some(item=>item.container_id===id)).map(a=>a.stage_name))];
      const editing=canWrite&&scanned&&u.state==='OPEN'&&!u.trailer_loaded&&!u.workshop_received;
      const confirmed=d=>u.seen.includes(d)&&!(u.holds||[]).some(h=>h.id===d);
      const wrong=u.seen.filter(d=>!u.expected.some(x=>x.id===d));
      const grouped=Boolean(u.pack_groups?.length);
      // Assigned Captain records actual counts, not individual QR observations.
      const bulkGroups=u.bulk_groups||[];
      const bulkIds=new Set(bulkGroups.flatMap(g=>g.display_ids));
      const individual=u.expected.filter(d=>!bulkIds.has(d.id));
      const captain=physicalPack?authorized:Boolean(t.captain_person_id && Number(t.captain_person_id)===Number(access.captain_person_id));
      const countEvidence=u.bulk_count_evidence;
      const savedCounts=countEvidence?.counts||{};
      const bulkMatches=countEvidence?.mode==='BULK'&&bulkGroups.every(g=>savedCounts[g.color]===g.quantity);
      const canCount=editing&&captain&&!u.kit&&!grouped;
      const countControls=bulkGroups.length?'<section><h4>Unlabelled bulk contents · Captain count</h4>'+
        bulkGroups.map((g,i)=>'<label>'+esc(g.color)+' · Expected '+g.quantity+
          (canCount?'<input data-captain-count data-index="'+i+'" type="number" min="0" max="100000" step="1" inputmode="numeric" placeholder="Actual count" value="'+
            (countEvidence?.mode==='BULK'&&Number.isInteger(savedCounts[g.color])?savedCounts[g.color]:'')+'">':
            ' · Actual '+(countEvidence?.mode==='BULK'?(savedCounts[g.color]??'Not counted'):'Not counted'))+'</label>').join('')+
        (canCount?'<button type="button" data-captain-bulk>Save actual counts</button>':'<p>'+(physicalPack?'Park Captain or Manager required.':'Only the assigned Captain may record these counts.')+'</p>')+
        (countEvidence?.mode==='BULK'?'<p>'+ (bulkMatches?'Captain counts match expected amounts.':'Count discrepancy · inventory review required; not released.')+'</p>':'')+
        (physicalPack?'<details><summary>Expected unlabelled items · verify before counting</summary><ul>'+
          u.expected.filter(d=>bulkIds.has(d.id)).map(d=>'<li>'+esc(d.name)+
            ((d.stages||[]).length?' · '+esc(d.stages.map(s=>s.stage_name).join(' / ')):'')+'</li>').join('')+'</ul></details>':'')+'</section>':'';
      const exceptionControls=canCount?'<details><summary>Inventory missing or unusable</summary><p>Record the actual count only. This does not verify the manifest or release packing.</p>'+
        '<label>Actual items<input data-exception-count type="number" min="0" max="100000" step="1" inputmode="numeric" value="'+
        (countEvidence?.mode==='INVENTORY_EXCEPTION'?(savedCounts['Actual items']??''):'')+'"></label><button type="button" data-captain-exception>Save inventory exception count</button></details>':'';
      handoff=editing&&!u.kit?packingStops({...u,expected:individual},physicalPack?null:t,getBoard().tasks,confirmed,esc,code,physicalPack):null;
      fields.innerHTML=`<h3>${code(id)} · ${esc(u.description)} · ${unitText(u)}</h3>
        <div data-pack-assignment>${physicalPack?'Physical Container packing · no scheduled assignment':'Scheduled task · '+esc(assignment)}</div>
        ${canWrite && (!scanned||editing&&!u.kit)?scanInput(scanned?(grouped?'Scan individual Display (optional for a complete group)':'Scan each Display'):'Scan '+code(id)+' first'):''}
        ${wrong.length?`<div role="alert" style="border:2px solid #ed9b31;padding:10px;margin:8px 0">
          ${wrong.map(d=>{
            const x=u.unexpected.find(item=>item.id===d);
            return `<div style="padding:6px 0"><strong>Wrong Display ${d} · ${esc(x?.name||'Unknown')}</strong>
              <div>${x?.home?'Belongs on '+code(x.home):'Check assignment'}</div>
              ${editing?`<button type="button" style="min-height:56px;margin-top:6px" data-remove="${d}">Physically removed</button>`:''}</div>`;
          }).join('')}
        </div>`:''}
        ${placementWarnings(u,code)}
        ${hint}
        ${handoff?handoff.html:''}
        ${handoff&&!u.accurate?`<button type="button" style="min-height:52px" data-pause>Pause · keep scans and review stops</button>`:''}
        ${!u.kit?`<p><strong>${individual.filter(d=>confirmed(d.id)).length} of ${individual.length} Displays ${grouped?'confirmed packed':'scanned'}</strong></p>`:''}
        ${countControls}${exceptionControls}${grouped?packingGroupControls(u,confirmed,esc,editing&&authorized&&!wrong.length&&!u.issue):''}
        ${grouped?'<details><summary>All Displays / individual checks</summary>':''}
        <div class="td-manifest">
        ${u.kit?'Captain confirms the entire repacked kit.':individual.map(d=>`<div>${confirmed(d.id)?'✓':'Missing'} · Display ${d.id} · ${esc(d.name)}</div>`).join('')||(bulkGroups.length?'No individually labelled Displays.':'<strong>Hold · No Display manifest. Inventory review required.</strong>')}
        </div>
        ${grouped?'</details>':''}
        ${editing&&!u.kit&&!wrong.length&&!u.issue&&!u.accurate&&u.expected.length&&u.expected.every(x=>u.seen.includes(x.id))?'<p>Scan the flagged display here once it is physically on this container.</p>':''}
        ${u.issue?'<strong>Hold · '+esc(u.issue)+'</strong>':''}

        ${editing&&u.kit&&authorized&&!u.kit_confirmed?`<p>${action('KIT','Confirm filled kit')}</p>`:''}
        ${u.kit_confirmed?'<p><strong>Kit confirmed</strong></p>':''}
        ${u.state==='READY'&&u.pickup_spot?`<p><strong>Pickup location</strong> · ${esc(u.pickup_spot)}</p>`:''}
        ${editing?`<label style="display:block">Exception note<input data-note maxlength="500"></label>
          ${!u.issue?action('ISSUE','Mark exception'):authorized?action('RESOLVE','Resolve exception'):''}
          ${u.accurate?action('END_CHECK','End check'):''}`:''}
        ${canWrite&&scanned&&authorized&&u.state==='CHECKED'&&u.accurate?pickupControls(t,stops,u):''}
        ${canWrite&&scanned&&authorized&&['READY','CHECKED'].includes(u.state)?
          `<details><summary style="padding:.9rem 0">Reopen check</summary>
          <label>Reason to reopen<input data-reopen-reason maxlength="500"></label>
          ${action('REOPEN','Reopen check')}</details>`:''}`;
      const stage=get('[data-pickup-stage]');
      if(stage)stage.onchange=()=>{get('[data-command="READY"]').disabled=!stage.value;};
      get('[data-scan]')?.focus();
    }
    // Serialize keyboard-wedge scans. Never call a queued or failed scan saved.
    async function record(op,display_id,notes,groups,countData){
      if(!current()||!dialog.open)return;
      queue.push({op,display_id,notes,groups,countData});
      if(session.busy)return;
      session.busy=true;
      get('[data-close]').disabled=true;
      try{
        while(queue.length){
          const entry=queue.shift();
          inFlight=entry.display_id||entry.op;
          const t=selectedTask();
          const u=t.units.find(u=>u.container_id===id);
          const corrected=entry.op==='SCAN' && (u.holds||[]).some(h=>h.id===entry.display_id && h.container);
          const duplicate=entry.op==='SCAN' && u.seen.includes(entry.display_id) && !(u.holds||[]).some(h=>h.id===entry.display_id);
          error.textContent='Saving…';
          await tdFieldSave(year,t,entry.op,{container_id:id,check_revision:u.revision,display_id:entry.display_id,notes:entry.notes,
            ...(entry.groups?{groups:entry.groups}:{}),...(entry.countData||{})});
          await load();
          if(!current())return;
          scanned=entry.op!=='REOPEN';
          error.textContent=entry.op==='GROUP_CONFIRM'?'Saved · selected groups physically confirmed':corrected?'Saved · DISP:'+entry.display_id+' checked here. Earlier placement cleared.':duplicate?'Duplicate scan · counted once':'Saved';
        }
        // Keep any partial barcode if a response arrives between wedge keystrokes.
        const partial=get('[data-scan]')?.value || '';
        paint();
        if(partial && get('[data-scan]'))get('[data-scan]').value=partial;
        render();
      }catch(err){
        unconfirmed=true;
        session.stopVideo?.();
        error.textContent=err.message+' · Refresh and verify before continuing. Unconfirmed entries: '+[inFlight,...queue.map(x=>x.display_id||x.op)].join(', ');
        queue=[];
      }finally{session.busy=false;get('[data-close]').disabled=false;}
    }
    fields.onclick=e=>{
      const b=e.target.closest('button');
      if(!b||session.busy)return;
      if(b.hasAttribute('data-captain-bulk')||b.hasAttribute('data-captain-exception')){
        if(unconfirmed||get('[data-scan]')?.value.trim()){error.textContent='Finish pending scans first.';return;}
        const unit=selectedTask().units.find(u=>u.container_id===id);
        const bulk=b.hasAttribute('data-captain-bulk');
        const inputs=bulk?[...fields.querySelectorAll('[data-captain-count]')]:[get('[data-exception-count]')];
        if(!inputs.length||inputs.some(x=>!x||x.value===''||!x.checkValidity()||!Number.isInteger(Number(x.value)))){
          error.textContent='Enter each actual whole-item count.';return;
        }
        const counts=Object.fromEntries(inputs.map(x=>[bulk?unit.bulk_groups[Number(x.dataset.index)].color:'Actual items',Number(x.value)]));
        void record('CAPTAIN_COUNT',null,null,null,{count_mode:bulk?'BULK':'INVENTORY_EXCEPTION',counts});
        return;
      }
      if(b.hasAttribute('data-select-groups')){
        fields.querySelectorAll('[data-group-stage]').forEach(c=>{c.checked=true;});
        return;
      }
      if(b.hasAttribute('data-confirm-groups')){
        if(unconfirmed||get('[data-scan]')?.value.trim()){
          error.textContent='Finish or verify pending scans first.';return;
        }
        const unit=selectedTask().units.find(u=>u.container_id===id);
        const selected=new Set([...fields.querySelectorAll('[data-group-stage]:checked')].map(c=>Number(c.dataset.groupStage)));
        const groups=(unit.pack_groups||[]).filter(g=>selected.has(g.stage_id))
            .map(({stage_id,display_ids})=>({stage_id,display_ids}));
        if(!groups.length){error.textContent='Select a physically loaded group first.';return;}
        void record('GROUP_CONFIRM',null,null,groups);
        return;
      }
      // A move does not reopen the check. REOPEN would erase the prior scans.
      if(b.hasAttribute('data-pause')){
        if(unconfirmed || get('[data-scan]')?.value.trim()){
          error.textContent='Verify unconfirmed scans before moving the container.';
          return;
        }
        // Keep the handoff visible until acknowledged. Pausing makes no
        // movement or release and leaves the last committed scans intact.
        session.stopVideo?.();
        session.message=code(id)+' · Saved · '+handoff.title;
        fields.innerHTML=`<h3>${code(id)} · Paused · saved scans kept</h3>${handoff.html}
          ${session.moveToStage?'<button type="button" class="primary" style="min-height:56px" data-move-stage>Move to another Stage</button>':''}
          <button type="button" style="min-height:56px" data-resume>Resume Pack here</button>`;
        get('[data-close]').textContent='Close';
        error.textContent='';
        dialog.scrollTop=0;
        get('[data-close]').focus({preventScroll:true});
        return;
      }
      if(b.hasAttribute('data-move-stage')){
        if(!unconfirmed && !queue.length)session.moveToStage?.();
        return;
      }
      if(b.hasAttribute('data-resume')){
        session.message='';
        get('[data-close]').textContent='Cancel';
        paint();
        return;
      }
      // The tap confirms physical removal of this one unexpected display.
      // Never attach a draft exception note to a removal event.
      if(b.hasAttribute('data-remove')){
        void record('REMOVE',Number(b.dataset.remove),null);
        return;
      }
      const op=b.dataset.command;
      if(!op)return; // Ignore the Stage selection click that just opened this check.
      let note=get('[data-note]')?.value.trim();
      if(op==='READY'){
        const stage=get('[data-pickup-stage]')?.value;
        if(!stage){error.textContent='Choose the pickup Stage.';return;}
        // The existing pickup list displays the saved spot without another lookup.
        note=[stage,get('[data-pickup-detail]')?.value.trim()].filter(Boolean).join(' · ');
      }
      if(op==='REOPEN')note=get('[data-reopen-reason]')?.value.trim();
      if(['ISSUE','RESOLVE','REOPEN'].includes(op)&&!note){
        error.textContent=op==='REOPEN'?'Enter a reason to reopen.':'Enter a note first.';
        return;
      }
      void record(op,null,note);
    };
    const acceptLabel=raw=>{
      const match=raw.match(/^(?:https?:\/\/[^/]+\/scan\/)?(CONT|DISP)[:/](\d+)\/?$/i);
      if(!match){error.textContent='Scan a Container or Display QR label.';return;}
      const n=Number(match[2]);
      if(!Number.isSafeInteger(n)||n<=0){error.textContent='Invalid label';return;}
      // Wedge readers can send the first Display before BEGIN_CHECK returns.
      // Queue behind that write only. A failed begin discards the queue.
      if(!scanned&&session.busy&&inFlight==='BEGIN_CHECK'&&match[1].toUpperCase()==='DISP'){
        if(!selectedTask().units.find(u=>u.container_id===id)?.kit)void record('SCAN',n,null);
        return;
      }
      if(!scanned){
        const assigned=selectedTask().units;
        if(match[1].toUpperCase()!=='CONT'||(id && n!==id)||!assigned.some(u=>u.container_id===n)){
          error.textContent=id?'Scan '+code(id)+' first.':'Scan a Container or Kit assigned to this task first.';
          return;
        }
        if(session.busy)return;
        id=n;
        const u=selectedTask().units.find(x=>x.container_id===id);
        if(u.state==='NEW' && !u.trailer_loaded)void record('BEGIN_CHECK',null,null);
        else{scanned=true;error.textContent='Unit matched';paint();}
      }else if(match[1].toUpperCase()==='DISP'){
        const u=selectedTask().units.find(x=>x.container_id===id);
        if((u.bulk_groups||[]).some(g=>g.display_ids.includes(n))){
          error.textContent='Unlabelled inventory requires an authorized Captain count.';return;
        }
        void record('SCAN',n,null);
      }
      else error.textContent='Scan a Display for '+code(id);
    };
    captureDialogLabel(dialog,'[data-scan]',acceptLabel);
    const camera=canWrite?packingCamera(session,acceptLabel):null;
    paint();

    // Record Location already received the Container label before choosing a task.
    if(session.containerScanned && canWrite){
      const unit=selectedTask()?.units.find(u=>u.container_id===id);
      if(!unit)return;
      if(unit.state==='NEW' && !unit.trailer_loaded)void record('BEGIN_CHECK',null,null);
      else{scanned=true;paint();}
    }
    if(session.captureMethod==='CAMERA_SCAN' && camera)void camera.start();
}

