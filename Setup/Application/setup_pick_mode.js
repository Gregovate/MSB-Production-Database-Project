(() => {
  'use strict';

  const startButton = document.getElementById('start-pick-mode');
  const stopButton = document.getElementById('stop-pick-mode');
  const panel = document.getElementById('pick-mode-panel');
  const feedback = document.getElementById('pick-mode-feedback');
  const networkState = document.getElementById('pick-mode-network');
  const queueState = document.getElementById('pick-mode-queue');
  const manualInput = document.getElementById('movement-manual-input');
  const manualGo = document.getElementById('movement-manual-go');
  const seasonSelect = document.getElementById('season-select');
  const trainingEntry = document.getElementById('pick-training-entry');
  const trainingSummary = document.getElementById('pick-training-summary');
  const trainingEnter = document.getElementById('enter-pick-training');
  const trainingExit = document.getElementById('exit-pick-training');
  const pickModeTitle = document.getElementById('pick-mode-title');
  const containersPicked = document.getElementById('pick-mode-containers-picked');
  const trainingCount = document.getElementById('pick-mode-training-count');

  const pageParams = new URLSearchParams(location.search);
  const trainingMode = pageParams.get('training') === '1';

  const DB_NAME = 'msb-setup-movement';
  const DB_VERSION = 1;
  const STORE_NAME = 'movement-queue';
  const DEVICE_KEY = 'msb.setup.movement.device-id';
  const SCAN_RESET_MS = 5000;

  let active = false;
  let scanBuffer = '';
  let scanResetTimer = null;
  let queuedPickKeys = new Set();
  let syncing = false;
  let trainingPickCount = 0;

  function bridge() {
    return window.MSBSetupPickList || null;
  }

  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  function deviceId() {
    let value = localStorage.getItem(DEVICE_KEY);
    if (!value) {
      value = uuid();
      localStorage.setItem(DEVICE_KEY, value);
    }
    return value;
  }

  function setFeedback(kind, message) {
    feedback.className = 'pick-mode-feedback ' + kind;
    feedback.textContent = message;
  }

  function refreshPanelCounts() {
    const current = bridge() && bridge().containersPickedCount
      ? bridge().containersPickedCount()
      : 0;
    if (containersPicked) containersPicked.textContent = String(current);
    if (trainingCount) {
      trainingCount.hidden = !trainingMode;
      const strong = trainingCount.querySelector('strong');
      if (strong) strong.textContent = String(trainingPickCount);
    }
  }

  function updateNetwork() {
    if (trainingMode) {
      networkState.textContent = navigator.onLine ? 'ONLINE' : 'OFFLINE';
      return;
    }
    networkState.textContent = navigator.onLine
      ? 'ONLINE'
      : 'OFFLINE — scans will queue locally';
  }

  function applyTrainingMode() {
    document.body.classList.toggle('pick-training-mode', trainingMode);
    if (trainingEntry) trainingEntry.hidden = false;
    if (trainingSummary) trainingSummary.textContent = trainingMode
      ? 'Training active — no recording'
      : 'Training / device test';
    if (trainingEnter) trainingEnter.hidden = trainingMode;
    if (trainingExit) trainingExit.hidden = !trainingMode;
    if (startButton) startButton.textContent = trainingMode ? 'Start Training Scan' : 'Start Scanning';
    if (stopButton) stopButton.textContent = trainingMode ? 'Exit Training' : 'Stop Scanner';
    if (pickModeTitle) pickModeTitle.textContent = trainingMode
      ? 'WORKSHOP PICK — TRAINING'
      : 'WORKSHOP PICK — READY';
    refreshPanelCounts();
  }

  function enterTrainingMode() {
    const confirmed = window.confirm(
      'Enter Pick List Training Mode?\n\n'
      + 'Nothing will be recorded or queued. The real Pick List and scanner validation will still be used.'
    );
    if (!confirmed) return;
    const url = new URL(location.href);
    url.searchParams.set('training', '1');
    location.href = url.toString();
  }

  function exitTrainingMode() {
    const url = new URL(location.href);
    url.searchParams.delete('training');
    location.href = url.toString();
  }

  function parseIdentity(raw) {
    const text = String(raw || '').trim();
    const compact = /^(CONT|DISP):(\d+)$/i.exec(text);
    if (compact) {
      const id = Number(compact[2]);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      return {
        asset_type: compact[1].toUpperCase() === 'CONT' ? 'CONTAINER' : 'DISPLAY',
        asset_id: id,
        identity: compact[1].toUpperCase() + ':' + id
      };
    }

    try {
      const url = new URL(text);
      const match = /\/scan\/(CONT|DISP)\/(\d+)(?:\/|$)/i.exec(url.pathname);
      if (!match) return null;
      const id = Number(match[2]);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      return {
        asset_type: match[1].toUpperCase() === 'CONT' ? 'CONTAINER' : 'DISPLAY',
        asset_id: id,
        identity: match[1].toUpperCase() + ':' + id
      };
    } catch (_error) {
      return null;
    }
  }

  function assetKey(assetType, assetId) {
    return assetType + ':' + assetId;
  }

  function findDemand(assetType, assetId) {
    const readiness = bridge() && bridge().readiness ? bridge().readiness() : null;
    return (readiness && readiness.physical_items || []).find(function (item) {
      return item.physical_type === assetType && Number(item.physical_id) === Number(assetId);
    }) || null;
  }

  function cachedPickValidation(identity) {
    const item = findDemand(identity.asset_type, identity.asset_id);
    if (!item) {
      const unit = bridge()?.takedown && identity.asset_type === 'CONTAINER' &&
        bridge().readiness()?.items?.find(u => Number(u.container_id) === Number(identity.asset_id));
      if (unit) {
        const reason = {VERIFY:'Verify location · confirm with a manager before loading',
          HOLD:'On hold · do not load', PARK:'Recorded in park', IN_TRANSIT:'Already in transit',
          IN_PLACE:'Already at Stage', SHARED:'Shared stops · manager review required'};
        return {ok:false,kind:'warning',message:identity.identity+' · '+(reason[unit.route] || 'Check Workshop eligibility')};
      }
      return {ok: false, kind: 'warning', message: identity.identity + ' — NOT ON CURRENT PICK LIST'};
    }
    if (bridge().itemDelayed(item)) {
      return {ok: false, kind: 'blocked', message: identity.identity + ' — DELAYED — DO NOT PICK YET'};
    }
    if (bridge().itemMoved(item)) {
      const status = String((item.current_observation && item.current_observation.movement_status) || 'MOVED');
      return {ok: false, kind: 'warning', message: identity.identity + ' — ALREADY ' + status};
    }
    if (queuedPickKeys.has(assetKey(identity.asset_type, identity.asset_id))) {
      return {ok: false, kind: 'offline', message: identity.identity + ' — PICK ALREADY QUEUED OFFLINE'};
    }
    return {ok: true, item: item};
  }

  function openQueueDb() {
    return new Promise(function (resolve, reject) {
      if (!('indexedDB' in window)) {
        reject(new Error('Durable offline storage is not available in this browser.'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {keyPath: 'client_event_id'});
          store.createIndex('occurred_at', 'occurred_at', {unique: false});
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('Offline queue could not be opened.')); };
    });
  }

  async function queueRows() {
    const db = await openQueueDb();
    return new Promise(function (resolve, reject) {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).getAll();
      request.onsuccess = function () {
        const rows = Array.isArray(request.result) ? request.result : [];
        rows.sort(function (a, b) { return String(a.occurred_at).localeCompare(String(b.occurred_at)); });
        resolve(rows);
      };
      request.onerror = function () { reject(request.error); };
      tx.oncomplete = function () { db.close(); };
    });
  }

  async function putQueue(row) {
    const db = await openQueueDb();
    await new Promise(function (resolve, reject) {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(row);
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
    db.close();
  }

  async function deleteQueue(clientEventId) {
    const db = await openQueueDb();
    await new Promise(function (resolve, reject) {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(clientEventId);
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
    db.close();
  }

  async function refreshQueueState() {
    try {
      const rows = await queueRows();
      queuedPickKeys = new Set(rows.filter(function (row) {
        return row.movement_action === 'PICKED' || row.movement_action === 'TAKEDOWN_PICK';
      }).map(function (row) {
        return assetKey(row.asset_type, row.asset_id);
      }));
      queueState.textContent = trainingMode
        ? 'Queue disabled' + (rows.length ? ' · real pending: ' + rows.length : '')
        : 'Offline queue: ' + rows.length;
      refreshPanelCounts();
      return rows;
    } catch (_error) {
      queueState.textContent = 'Offline queue unavailable';
      return [];
    }
  }

  function movementPayload(identity, captureMethod) {
    const access = bridge() && bridge().access ? bridge().access() : {};
    return {
      season_year: Number(seasonSelect && seasonSelect.value || 2026),
      client_event_id: uuid(),
      asset_type: identity.asset_type,
      asset_id: identity.asset_id,
      movement_action: 'PICKED',
      occurred_at: new Date().toISOString(),
      device_id: deviceId(),
      captured_operator_email: String(access.authenticated_email || '').trim().toLowerCase(),
      capture_method: captureMethod,
      offline_captured: !navigator.onLine
    };
  }

  async function postMovement(payload) {
    if (trainingMode) {
      throw new Error('Training Mode blocks Setup movement writes.');
    }
    const response = await fetch('../api/setup/movements', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-MSB-Setup-Command': '1'
      },
      body: JSON.stringify(payload)
    });
    let data = {};
    try {
      data = await response.json();
    } catch (_error) {}
    if (!response.ok) {
      const error = new Error(data.error || ('HTTP ' + response.status));
      error.httpStatus = response.status;
      throw error;
    }
    // A sign-in redirect or an empty 200 response cannot acknowledge an arrival.
    if (payload.movement_action === 'WEST_LOT_ARRIVAL' &&
        (!data.movement?.setup_movement_event_id || data.movement.movement_action !== 'STAGED'
         || data.movement.asset_type !== 'CONTAINER' || Number(data.movement.asset_id) !== payload.asset_id)) {
      throw new Error('Arrival not acknowledged');
    }
    if (payload.movement_action === 'TAKEDOWN_PICK' &&
        (!data.movement?.setup_movement_event_id || data.movement.movement_action !== 'PICKED'
         || Number(data.movement.asset_id) !== payload.asset_id)) throw new Error('Pickup not acknowledged');
    if (!data.movement?.setup_movement_event_id) throw new Error('Movement not acknowledged');
    return data.movement;
  }

  async function queueMovement(payload) {
    if (trainingMode) {
      throw new Error('Training Mode blocks the offline movement queue.');
    }
    await putQueue(Object.assign({}, payload, {
      offline_captured: true,
      queue_status: 'QUEUED'
    }));
    queuedPickKeys.add(assetKey(payload.asset_type, payload.asset_id));
    await refreshQueueState();
  }

  async function sendOrQueue(payload) {
    if (!navigator.onLine) {
      await queueMovement(payload);
      return {queued: true};
    }
    try {
      return {movement: await postMovement(payload), queued: false};
    } catch (error) {
      if (!error.httpStatus || error.httpStatus >= 500) {
        await queueMovement(payload);
        return {queued: true};
      }
      throw error;
    }
  }

  // Never queue an override. A fresh server decision is required at both taps.
  let scanOfferPending = false;
  function chooseScanPick(offer) {
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      dialog.style.cssText = 'width:min(460px,88vw);padding:18px;border-radius:12px;background:#112036;color:white;border:1px solid #90caff';
      let choice = null;
      function line(tag, text) {
        const el = document.createElement(tag);
        el.textContent = text;
        dialog.append(el);
        return el;
      }
      const code = 'C' + String(offer.container_id).padStart(3,'0');
      line('h2',offer.verify_workshop ? code+' · Scheduled · Verify location' : 'Add '+code+' to the Pick List?');
      line('p',offer.description);
      if (offer.verify_workshop) line('p','Is this unit physically at the Workshop and being loaded now? The previous location is from Setup. This records the pick and keeps the scheduled destination.');
      else line('p','Confirm only if you are physically loading this unit at the Workshop for the park now. This records the pick.');
      const preferred = offer.stages.find(stage => Number(stage.stage_id) === Number(offer.default_stage_id));
      if (preferred) line('p','Default destination: '+preferred.stage_name+'. Change only if needed.');
      else if (offer.unlinked) line('p','No Stage is assigned to this pick. Choose its destination below.');
      function button(label, id) {
        const b = line('button',label);
        b.type = 'button';
        b.style.cssText = 'width:100%;min-height:58px;margin:6px 0;font-size:18px;color:white;background:' + (id ? '#15643d' : '#49566a');
        b.onclick = () => { choice = id; dialog.close(); };
        return b;
      }
      if (offer.stages.length > 6) {
        const select = line('select','');
        select.style.cssText='width:100%;min-height:48px;font-size:18px';
        select.append(new Option('Choose destination Stage',''));
        for (const stage of offer.stages) select.append(new Option(stage.stage_name,stage.stage_id));
        const confirm = button('Add & Pick',null);
        if (preferred) select.value=String(preferred.stage_id);
        const updateConfirm=()=>{confirm.disabled=!select.value;confirm.style.background=select.value?'#15643d':'#49566a';};
        updateConfirm();
        select.onchange=updateConfirm;
        confirm.onclick=()=>{if (select.value) {choice=Number(select.value);dialog.close();}};
      } else {
        const ordered = preferred ? [preferred,...offer.stages.filter(stage=>stage!==preferred)] : offer.stages;
        for (const stage of ordered) button((offer.verify_workshop ? 'Confirm Workshop & Pick · ' : 'Add & Pick · ') + stage.stage_name,stage.stage_id);
      }
      const cancel = button('Cancel',null);
      cancel.autofocus = true;
      dialog.onclose = () => { dialog.remove(); resolve(choice); };
      document.body.append(dialog);
      dialog.showModal();
      cancel.focus();
    });
  }

  async function offerScanPick(identity, method) {
    const id = Number(identity.asset_id);
    const unit = () => bridge()?.readiness?.()?.items?.find(u => Number(u.container_id) === id);
    const verify = unit()?.route === 'VERIFY';
    const eligible = () => active && !atWest && !trainingMode && navigator.onLine &&
      scanPoint.value === 'WORKSHOP' && seasonSelect.value === '2026' && bridge()?.takedown &&
      ['HID_SCAN','MANUAL_ENTRY'].includes(method) && identity.asset_type === 'CONTAINER' &&
      !queuedPickKeys.has(assetKey('CONTAINER',id)) &&
      (verify ? unit()?.route === 'VERIFY' : !unit() || unit()?.route === 'SHARED');
    if (!eligible()) return false;
    if (scanOfferPending) return true;
    scanOfferPending = true;
    const url = '../api/setup/movements/takedown-scan-pick/' + id + (verify ? '?intent=verify-workshop' : '');
    let submitted = false;
    try {
      const command = movementPayload(identity,method);
      const preview = await fetch(url+(verify?'&':'?')+'season_year=2026',{cache:'no-store'});
      const {offer,error} = await preview.json();
      if (!preview.ok) throw new Error(error || 'Workshop permission could not be checked');
      if (offer?.blocked_reason) {setFeedback('blocked',identity.identity+' · '+offer.blocked_reason);return true;}
      if (!offer || Boolean(offer.verify_workshop) !== verify || offer.container_id !== id || !offer.stages?.length || !eligible()) {
        setFeedback('warning',identity.identity+' · No Workshop offer returned · refresh or ask a manager');return true;
      }
      const stage_id = await chooseScanPick(offer);
      if (!stage_id || !eligible()) {
        setFeedback('ready',identity.identity+' · Cancelled · scan next');
        return true;
      }
      const {client_event_id,device_id,captured_operator_email,capture_method,season_year} = command;
      submitted = true;
      const response = await fetch(url,{method:'POST',cache:'no-store',
        headers:{'Content-Type':'application/json','X-MSB-Setup-Command':'1'},
        body:JSON.stringify({confirm_workshop:true,operation:'TAKEDOWN',stage_id,client_event_id,device_id,
          captured_operator_email,capture_method,season_year})});
      const {movement,error:failure} = await response.json();
      if (!response.ok && response.status>=400 && response.status<500) {
        setFeedback('blocked',identity.identity+' · '+(failure || 'Workshop pick rejected')+' · check and refresh');
        return true;
      }
      if (!response.ok || !movement?.setup_movement_event_id || movement.asset_id !== id ||
          movement.asset_type !== 'CONTAINER' || movement.movement_action !== 'PICKED') throw new Error();
      setFeedback('success',identity.identity+(verify?' · Workshop confirmed and picked for park transport':' · Added and picked for park transport'));
      await bridge().reload().catch(() => setFeedback('warning',identity.identity+' · Picked · refresh list'));
    } catch (error) {
      setFeedback('warning',identity.identity + (submitted ? ' · Pick unconfirmed · refresh before retrying' :
        ' · '+(error.message || 'Unable to check Workshop permission')));
    } finally {
      scanOfferPending = false;
    }
    return true;
  }

  async function recordPick(identity, captureMethod) {
    let validation = cachedPickValidation(identity);
    // A picker may keep this page open while live demand/container membership
    // changes. Online rejections must use refreshed demand, not yesterday's tab.
    if (!validation.ok && navigator.onLine && bridge()?.reload) {
      try {
        await bridge().reload();
        validation = cachedPickValidation(identity);
      } catch (error) {
        setFeedback('warning', 'Unable to verify live Pick List: ' + (error.message || error));
        return;
      }
    }
    if (!validation.ok) {
      if (await offerScanPick(identity, captureMethod)) return;
      setFeedback(validation.kind, validation.message);
      return;
    }

    if (trainingMode) {
      trainingPickCount += 1;
      refreshPanelCounts();
      setFeedback('success', 'WOULD PICK ' + identity.identity + ' FOR PARK TRANSPORT · NOT RECORDED');
      return;
    }

    try {
      const command = movementPayload(identity, captureMethod);
      if (bridge()?.takedown) {
        command.operation='TAKEDOWN';
        command.movement_action='TAKEDOWN_PICK';
      }
      const result = await sendOrQueue(command);
      if (result.queued) {
        setFeedback('offline', identity.identity + ' — PICK QUEUED OFFLINE');
      } else {
        const movement = result.movement || {};
        if (bridge() && bridge().settlePicked) {
          bridge().settlePicked(identity, movement);
        }
        setFeedback('success', identity.identity + ' — PICKED FOR PARK TRANSPORT');
        if (bridge() && bridge().reload) {
          void bridge().reload().catch(function () {
            setFeedback(
              'warning',
              identity.identity + ' — PICKED, but Pick List refresh is delayed. Continue scanning; authoritative refresh will retry on the next load.'
            );
          });
        }
      }
    } catch (error) {
      const message = String(error.message || error);
      const kind = /DELAYED|DO NOT PICK/i.test(message) ? 'blocked' : 'warning';
      setFeedback(kind, identity.identity + ' — ' + message);
      try { await bridge().reload(); } catch (_error) {}
    }
  }

  // Only the physical stop is selected. This is never a Workshop pick.
  const scanPoint = document.getElementById('scan-point');
  const westLog = document.getElementById('west-log');
  const westRows = document.getElementById('west-rows');
  const westReceipts = new Map();
  let atWest = false;

  function showWestResult(payload, state) {
    const item = westReceipts.get(payload.asset_id);
    if (item && item.event === payload.client_event_id) {
      item.row.textContent = 'C' + String(payload.asset_id).padStart(3, '0') + ' · ' + state;
    }
  }

  async function recordWest(raw, method) {
    const text = method === 'MANUAL_ENTRY' ? raw.replace(/^C?(\d+)$/i, 'CONT:$1') : raw;
    const id = parseIdentity(text);
    if (!id || id.asset_type !== 'CONTAINER' || method === 'TOUCH_SELECT') {
      return setFeedback('blocked', 'Scan a physical Container or Kit, or enter its printed number.');
    }
    // Temporary holding can span New Year. The selected show owns the scan.
    if (seasonSelect.value !== '2026') {
      return setFeedback('blocked', 'Select the 2026 show for west lot arrivals.');
    }
    if (trainingMode) return setFeedback('success', id.identity + ' · TRAINING · NOT RECORDED');
    if (westReceipts.has(id.asset_id)) {
      return setFeedback('warning', id.identity + ' · already listed. Check the result below.');
    }
    const payload = {...movementPayload(id, method), operation: 'TAKEDOWN',
      movement_action: 'WEST_LOT_ARRIVAL'};
    if (!payload.captured_operator_email || !bridge()?.access?.().can_move_setup_assets) {
      return setFeedback('blocked', 'Sign in with movement access before recording arrivals.');
    }
    const row = document.createElement('li');
    westRows.prepend(row);
    westReceipts.set(id.asset_id, {row, event: payload.client_event_id});
    showWestResult(payload, 'Saving…');
    // Reserve the ID before awaiting IndexedDB so rapid scans cannot race.
    try {
      const pending = (await queueRows()).find(r => r.asset_type === 'CONTAINER'
        && r.asset_id === id.asset_id && r.movement_action === payload.movement_action
        && r.season_year === payload.season_year);
      if (pending) {
        westReceipts.get(id.asset_id).event = pending.client_event_id;
        showWestResult(pending, pending.queue_status === 'FAILED' ? 'Needs review' : 'Already pending');
        if (atWest) setFeedback('warning', id.identity + ' · check pending queue');
        return;
      }
      const result = await sendOrQueue(payload);
      const status = result.queued ? 'Pending sync' : 'West lot recorded';
      showWestResult(payload, status);
      if (atWest) setFeedback(result.queued ? 'offline' : 'success', id.identity + ' · ' + status);
    } catch (error) {
      showWestResult(payload, 'Check before retry · ' + error.message);
      westReceipts.delete(id.asset_id);
      if (atWest) setFeedback('blocked', id.identity + ' · ' + error.message);
    }
  }

  function westView(on) {
    atWest = on;
    scanPoint.disabled = active;
    westLog.hidden = !on;
    document.getElementById('pick-list').closest('section').hidden = on;
    containersPicked.parentElement.hidden = on;
    manualInput.placeholder = on ? 'C034 or 034' : 'CONT:34 or DISP:323';
    manualInput.inputMode = on ? 'numeric' : 'text';
    manualGo.textContent = on ? 'Record' : 'Use';
    if (on) {
      pickModeTitle.textContent = 'WEST LOT · 2026 TAKEDOWN' + (trainingMode ? ' · TRAINING' : '');
      setFeedback('ready', 'Scan after unloading · temporary hold only');
    } else {
      applyTrainingMode();
    }
    updateNetwork();
  }

  function resetScanEntry() {
    clearScanTimer();
    scanBuffer = '';
    if (manualInput) manualInput.value = '';
  }

  async function handleIdentity(raw, captureMethod) {
    const submitted = String(raw || '').trim();
    resetScanEntry();

    if (!active || scanOfferPending) return;
    if (atWest) {
      // Return keyboard focus to HID capture after a manual Enter.
      manualInput.blur();
      return recordWest(submitted, captureMethod);
    }
    const identity = parseIdentity(submitted);
    if (!identity) {
      setFeedback('blocked', 'INVALID IDENTITY — expected CONT:<id>, DISP:<id>, or a permanent scan URL.');
      return;
    }
    await recordPick(identity, captureMethod);
  }

  function clearScanTimer() {
    if (scanResetTimer) window.clearTimeout(scanResetTimer);
    scanResetTimer = null;
  }

  function scheduleScanReset() {
    clearScanTimer();
    scanResetTimer = window.setTimeout(function () {
      scanBuffer = '';
      scanResetTimer = null;
    }, SCAN_RESET_MS);
  }

  function isEditableTarget(target) {
    return target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || target instanceof HTMLSelectElement
      || (target && target.isContentEditable);
  }

  function captureKeydown(event) {
    if (!active || event.defaultPrevented || event.isComposing) return;
    // Scanner suffixes must never activate a focused destination button.
    if (scanOfferPending && (event.key === 'Enter' || event.key.length === 1)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopImmediatePropagation();
      clearScanTimer();
      const value = scanBuffer;
      scanBuffer = '';
      if (value.trim()) void handleIdentity(value, 'HID_SCAN');
      return;
    }

    if (event.key && event.key.length === 1) {
      event.preventDefault();
      event.stopImmediatePropagation();
      scanBuffer += event.key;
      scheduleScanReset();
    }
  }

  function startPicking() {
    if (active) return;
    // Lock the physical location for this run. The caller never selects a movement type.
    if (!scanPoint.reportValidity()) return;
    const west = scanPoint.value === 'WEST';
    if (west && seasonSelect.value !== '2026') return;
    const access = bridge() && bridge().access ? bridge().access() : {};
    if (!access.can_move_setup_assets) {
      panel.hidden = false;
      setFeedback('blocked', 'This signed-in account is not authorized for Setup movement.');
      return;
    }

    active = true;
    scanBuffer = '';
    document.body.classList.add('pick-mode-active');
    panel.hidden = false;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    setFeedback(
      'ready',
      'READY — scan the next Pick List item'
    );
    westView(west);
    refreshPanelCounts();
    void refreshQueueState();
    if (atWest && navigator.onLine && !trainingMode) void syncQueue();
  }

  function stopPicking() {
    active = false;
    scanBuffer = '';
    clearScanTimer();
    document.body.classList.remove('pick-mode-active');
    panel.hidden = true;
    resetScanEntry();
    scanPoint.value = seasonSelect.value === '2026' ? '' : 'WORKSHOP';
    westView(false);
    if (navigator.onLine) void bridge()?.reload?.().catch(() => {});
  }

  async function syncQueue() {
    if (trainingMode || syncing || !navigator.onLine) return;
    syncing = true;
    try {
      const rows = await queueRows();
      for (const row of rows) {
        // Never replay a former operator's queue under a different session.
        const owner = String(row.captured_operator_email || '').trim().toLowerCase();
        if (!owner || owner !== String(bridge()?.access?.()?.authenticated_email || '').trim().toLowerCase()) {
          setFeedback('blocked', 'Queue held for the original operator. Switch operator before retrying.');
          break;
        }
        try {
          await postMovement(Object.assign({}, row, {offline_captured: true}));
          await deleteQueue(row.client_event_id);
          if (row.movement_action === 'WEST_LOT_ARRIVAL') showWestResult(row, 'West lot recorded');
        } catch (error) {
          if (!error.httpStatus || error.httpStatus >= 500) break;
          if (row.movement_action === 'WEST_LOT_ARRIVAL') showWestResult(row, 'Needs review · ' + error.message);
          await putQueue(Object.assign({}, row, {
            queue_status: 'FAILED',
            last_error: String(error.message || error)
          }));
          setFeedback('blocked', 'OFFLINE SYNC NEEDS REVIEW — '
            + row.asset_type + ':' + row.asset_id + ' — ' + (error.message || error));
          break;
        }
      }
      await refreshQueueState();
      try { await bridge().reload(); } catch (_error) {}
    } finally {
      syncing = false;
    }
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      await navigator.serviceWorker.register('service-worker.js', {scope: './'});
      await navigator.serviceWorker.ready;
      const year = encodeURIComponent(seasonSelect && seasonSelect.value || '2026');
      await Promise.allSettled([
        fetch('../api/setup/material-readiness?season_year=' + year, {cache: 'no-store'}),
        fetch('../api/setup/access', {cache: 'no-store'})
      ]);
    } catch (_error) {}
  }

  manualGo.addEventListener('click', function () {
    if (manualInput.value.trim()) void handleIdentity(manualInput.value, 'MANUAL_ENTRY');
  });
  manualInput.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (manualInput.value.trim()) void handleIdentity(manualInput.value, 'MANUAL_ENTRY');
  });

  document.addEventListener('keydown', captureKeydown, true);
  document.addEventListener('msb-movement-select', function (event) {
    const identity = event.detail && event.detail.identity;
    if (active && identity) void handleIdentity(identity, 'TOUCH_SELECT');
  });
  // Changing the season reloads Pick List. Do not change modes on focus.
  document.getElementById('west-stop').disabled = seasonSelect.value !== '2026';
  scanPoint.value = seasonSelect.value === '2026' ? '' : 'WORKSHOP';
  westView(false);
  startButton.addEventListener('click', startPicking);
  stopButton.addEventListener('click', function () {
    if (trainingMode) {
      exitTrainingMode();
      return;
    }
    stopPicking();
  });
  trainingEnter?.addEventListener('click', enterTrainingMode);
  trainingExit?.addEventListener('click', exitTrainingMode);
  document.addEventListener('msb-pick-list-rendered', refreshPanelCounts);
  window.addEventListener('online', function () {
    updateNetwork();
    void syncQueue();
  });
  window.addEventListener('offline', updateNetwork);

  applyTrainingMode();
  updateNetwork();
  void refreshQueueState();
  void registerServiceWorker();
  // Wait for the Pick List to resolve the operator before starting replay.
  document.addEventListener('msb-pick-list-rendered', () => void syncQueue(), {once:true});
})();
