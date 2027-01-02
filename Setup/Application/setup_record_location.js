(() => {
  'use strict';

  const el = (id) => document.getElementById(id);
  const manualInput = el('movement-manual-input');
  const manualForm = el('movement-manual-form');
  const searchInput = el('movement-search-input');
  const searchGo = el('movement-search-go');
  const searchResults = el('movement-search-results');
  const scannerToggle = el('movement-scanner-toggle');
  const scannerStatus = el('movement-scanner-status');
  const identityTitle = el('movement-identity-title');
  const cameraToggle = el('movement-camera-toggle');
  const cameraStatus = el('movement-camera-status');
  const cameraPanel = el('movement-camera-panel');
  const cameraVideo = el('movement-camera-video');
  const gpsToggle = el('movement-gps-toggle');
  const gpsState = el('movement-gps');
  const gpsCandidates = el('movement-gps-candidates');
  const gpsCandidateButtons = el('movement-gps-candidate-buttons');
  const knownReference = el('movement-known-reference');
  const locationNote = el('movement-location-note');
  const referenceStatus = el('movement-reference-status');
  const pendingPanel = el('movement-pending');
  const pendingTitle = el('movement-pending-title');
  const pendingState = el('movement-pending-state');
  const homeLocationReview = el('movement-home-location');
  const reviewLocation = el('movement-review-location');
  const unloadGroups = el('movement-unload-groups');
  const selectionSummary = el('movement-selection-summary');
  const reviewDialog = el('movement-review-dialog');
  const reviewBody = el('movement-review-body');
  const recordHere = el('movement-record-here');
  const returnHome = el('movement-return-home');
  const clearPendingButton = el('movement-clear-pending');
  const feedback = el('movement-feedback');
  const networkState = el('movement-network');
  const queueState = el('movement-queue');
  const operatorBadge = el('operator-badge');
  const trainingEnter = el('training-enter');
  const trainingExit = el('training-exit');
  const trainingEntry = el('training-entry');
  const trainingBanner = el('training-banner');
  const locationPanel = document.querySelector('.location-panel');

  const pageParams = new URLSearchParams(location.search);
  const trainingMode = pageParams.get('training') === '1';

  const DB_NAME = 'msb-setup-movement';
  const DB_VERSION = 1;
  const STORE_NAME = 'movement-queue';
  const DEVICE_KEY = 'msb.setup.movement.device-id';
  const ACCESS_CACHE_KEY = 'msb.setup.movement.access';
  const REFERENCE_CACHE_KEY = 'msb.setup.record-location.references';
  const SEASON_CACHE_KEY = 'msb.setup.record-location.verified-seasons';
  // GAL 2027-01-01 #512: independent read cache; never replace the movement queue.
  const INQUIRY_CACHE_PREFIX = 'msb.setup.inquiry.v1.';
  const INPUT_PREFERENCE_KEY = 'msb.setup.scan-input';
  let inquirySnapshot = null, inquiryRequest = null;
  const GPS_CURRENT_MS = 15000;
  const SCAN_RESET_MS = 5000;

  let access = null;
  let referenceSet = null;
  let setupReferenceStatus = '';
  let stageRequest = 0;
  let latestPosition = null;
  let watchId = null;
  // One explicit mode per run. Lock it while an asset is under review.
  const movementMode = el('movement-mode');
  const seasonSelect = el('movement-season');
  let activeSeasonYear = null;
  let verifiedSeasons = [];
  const parkStaging = () => movementMode.value === 'park';
  let pendingIdentity = null;
  let parkGuideIdentity = null;
  let referenceUnavailable = false;
  let pendingCaptureMethod = 'HID_SCAN';
  let pendingContents = null;
  let pendingStateRow = null;
  let contentsDecision = null;
  let identifyRemaining = false;
  let remainingMode = null;
  let unloadedHereDisplayIds = new Set();
  let contentsView = 'CONTENTS';
  let remainingDisplayIds = null;
  let remainingSearch = '';
  let reviewing = false;
  let displayPlacement = null;
  let placementStageId = null;
  let recording = false;
  let selectionGeneration = 0;
  let scanBuffer = '';
  let scanResetTimer = null;
  let scannerActive = false;
  let syncing = false;
  let cameraStream = null;
  let cameraFrame = null;
  let barcodeDetector = null;

  function seasonYear() {
    return activeSeasonYear;
  }

  // The show season is a database identity, not the local calendar year.
  // January Takedown remains in the previous year's active Setup Session.
  function setSeason(year) {
    if (!verifiedSeasons.some(row => Number(row.season_year) === year))
      throw new Error('Select an available Setup season.');
    setParkGuide(null);
    activeSeasonYear = year;
    inquirySnapshot = null;
    seasonSelect.value = String(year);
    const url = new URL(location.href);
    url.searchParams.set('season_year', String(year));
    history.replaceState(null, '', url);
    renderScannerLayoutState();
  }

  async function resolveSeason() {
    const requested = Number(pageParams.get('season_year'));
    let seasons;
    try {
      const data = await apiJson('../api/setup/seasons', {cache:'no-store'});
      if (!Array.isArray(data.seasons)) throw new Error('Setup season list unavailable.');
      seasons = data.seasons;
      localStorage.setItem(SEASON_CACHE_KEY, JSON.stringify(seasons));
    } catch (error) {
      // Offline work may use only a previously verified explicit season.
      // Never guess the current show or treat a network failure as an empty list.
      if ((error.httpStatus && error.httpStatus < 500) || !Number.isInteger(requested) || requested <= 2000) throw error;
      seasons = JSON.parse(localStorage.getItem(SEASON_CACHE_KEY) || '[]');
    }
    verifiedSeasons = seasons.filter(row => Number.isInteger(Number(row.season_year))
      && Number(row.season_year) > 2000 && row.setup_session_id
      && row.session_status && !['COMPLETE','HISTORICAL_VERIFICATION'].includes(row.session_status));
    seasonSelect.replaceChildren(new Option('Select show season…',''));
    for (const row of verifiedSeasons) {
      const year = Number(row.season_year);
      seasonSelect.add(new Option(year + (row.active_flag ? ' — Active' : ' — ' + row.session_status), String(year)));
    }
    const explicit = verifiedSeasons.find(row => Number(row.season_year) === requested);
    const active = verifiedSeasons.filter(row => row.active_flag);
    const selected = explicit || (navigator.onLine && active.length === 1 ? active[0] : null);
    if (selected) {
      setSeason(Number(selected.season_year));
      if (requested && requested !== activeSeasonYear)
        setFeedback('ready', 'Using active show season ' + activeSeasonYear + ' — previous season unavailable.');
    } else {
      setFeedback('blocked', 'Choose an available Setup season before starting the scanner.');
    }
    renderScannerLayoutState();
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

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function setFeedback(kind, message) {
    feedback.className = 'feedback ' + kind;
    feedback.textContent = message;
  }

  function renderScannerLayoutState() {
    document.body.classList.toggle('record-location-scanner-active', scannerActive);
    // Park Staging has no contents checklist; keep its action with the location review.
    document.body.classList.toggle('record-location-park-staging', parkStaging());
    document.body.classList.toggle('record-location-dock-visible', Boolean(pendingIdentity) && !parkStaging());
    document.body.classList.toggle(
      'record-location-asset-pending',
      Boolean(scannerActive && pendingIdentity)
    );

    const seasonLocked = scannerActive || Boolean(cameraStream) || Boolean(pendingIdentity) || recording || reviewing;
    seasonSelect.disabled = seasonLocked || !verifiedSeasons.length;
    movementMode.disabled = seasonLocked || !seasonYear();
    scannerToggle.disabled = !seasonYear() && !scannerActive;
    el('active-mode').textContent = movementMode.value
      ? modeNames[movementMode.value].toUpperCase() + ' · ' + seasonYear() : '';
    el('mode-preselect').hidden = scannerActive;
    el('running-mode').hidden = !scannerActive;
    el('current-job').textContent = parkStaging() ? 'Takedown · Park Staging' : modeNames[movementMode.value] || '';
    el('change-mode').disabled = Boolean(pendingIdentity) || recording || reviewing;
    if (!identityTitle) return;
    if (scannerActive && pendingIdentity) {
      identityTitle.textContent = pendingIdentity.identity + ' — location pending';
    } else if (scannerActive) {
      identityTitle.textContent = modeNames[movementMode.value] + ' · ' + seasonYear();
    } else {
      identityTitle.textContent = 'Container / Display';
    }
  }

  function updateNetwork() {
    if (trainingMode) {
      networkState.textContent = navigator.onLine
        ? 'ONLINE · TRAINING READ-ONLY'
        : 'OFFLINE · TRAINING READ-ONLY';
      return;
    }
    networkState.textContent = navigator.onLine
      ? 'ONLINE'
      : 'OFFLINE — observations will queue locally';
  }

  function applyTrainingMode() {
    document.body.classList.toggle('training-mode', trainingMode);
    if (trainingBanner) trainingBanner.hidden = !trainingMode;
    if (trainingExit) trainingExit.hidden = !trainingMode;
    if (trainingEntry) trainingEntry.hidden = trainingMode;
    if (recordHere) recordHere.textContent = trainingMode ? 'Test Record Here' : 'Record Here';
    if (returnHome) returnHome.textContent = trainingMode ? 'Test Return Home' : 'Returned to Home Location';
    if (trainingMode && queueState) queueState.textContent = 'Training — movement queue disabled';
    renderRecordReadiness();
  }

  function enterTrainingMode() {
    const confirmed = window.confirm(
      'Enter Record Location Training Mode?\n\n'
      + 'Nothing will be recorded or queued. Use this only for deliberate device/operator practice.'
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
    const compact = /^(CONT|DISP|CTRL):(\d+)$/i.exec(text);
    if (compact) {
      const id = Number(compact[2]);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      return {
        asset_type: ({CONT:'CONTAINER',DISP:'DISPLAY',CTRL:'CONTROLLER'})[compact[1].toUpperCase()],
        asset_id: id,
        identity: compact[1].toUpperCase() + ':' + id
      };
    }

    try {
      const url = new URL(text);
      const match = /\/scan\/(CONT|DISP|CTRL)\/(\d+)(?:\/|$)/i.exec(url.pathname);
      if (!match) return null;
      const id = Number(match[2]);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      return {
        asset_type: ({CONT:'CONTAINER',DISP:'DISPLAY',CTRL:'CONTROLLER'})[match[1].toUpperCase()],
        asset_id: id,
        identity: match[1].toUpperCase() + ':' + id
      };
    } catch (_error) {
      return null;
    }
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
    if (trainingMode) {
      queueState.textContent = 'Training — movement queue disabled';
      return [];
    }
    try {
      const rows = await queueRows();
      queueState.textContent = 'Offline queue: ' + rows.length;
      if (access) void reviewQueue();
      return rows;
    } catch (_error) {
      queueState.textContent = 'Offline queue unavailable';
      return [];
    }
  }

  async function apiJson(url, options) {
    const response = await fetch(url, options || {cache: 'no-store'});
    let data = {};
    try {
      data = await response.json();
    } catch (_error) {
      if (response.ok) {
        const error = new Error('Server did not return Setup data. Check connection or sign-in.');
        error.httpStatus = response.redirected ? 401 : 502;
        throw error;
      }
    }
    if (!response.ok) {
      const error = new Error(data.error || ('HTTP ' + response.status));
      error.httpStatus = response.status;
      throw error;
    }
    return data;
  }

  async function loadAccess() {
    try {
      const data = await apiJson('../api/setup/access', {cache: 'no-store'});
      access = data.access || {};
      localStorage.setItem(ACCESS_CACHE_KEY, JSON.stringify(access));
    } catch (error) {
      if (error.httpStatus && error.httpStatus < 500) {
        localStorage.removeItem(ACCESS_CACHE_KEY);
        access = null;
        throw error;
      }
      const cached = localStorage.getItem(ACCESS_CACHE_KEY);
      if (!cached) throw error;
      access = JSON.parse(cached);
    }

    window.msbBindOperator?.(access);
    operatorBadge.textContent = (access.display_name || access.authenticated_email || 'Signed in')
      + ' · ' + (access.role_name || 'Setup');
    if (!access.can_move_setup_assets && !access.can_read_setup && !canPack()) {
      setFeedback('blocked', 'This signed-in account is not authorized to record Setup locations.');
      throw new Error('Setup asset movement is not authorized for this account.');
    }
  }

  function inquiryCacheKey() {
    const email = String(access?.authenticated_email || '').trim().toLowerCase();
    return email && seasonYear() ? INQUIRY_CACHE_PREFIX + encodeURIComponent(email) + '.' + seasonYear() : null;
  }

  function validSnapshot(snapshot) {
    const expected = verifiedSeasons.find(s=>Number(s.season_year)===seasonYear());
    return Boolean(inquiryCacheKey() && snapshot?.format_version===1
      && Number(snapshot.session?.season_year)===seasonYear()
      && String(snapshot.session?.setup_session_id)===String(expected?.setup_session_id)
      && String(snapshot.operator_email || '').trim().toLowerCase()===String(access.authenticated_email).trim().toLowerCase()
      && Number.isFinite(Date.parse(snapshot.generated_at)) && Array.isArray(snapshot.items));
  }

  function readDownloadedInquiry() {
    if (validSnapshot(inquirySnapshot)) return inquirySnapshot;
    const key = inquiryCacheKey();
    if (!key) return null;
    try {
      const cached = JSON.parse(localStorage.getItem(key) || 'null');
      if (validSnapshot(cached)) inquirySnapshot = cached;
    } catch (_error) {}
    return validSnapshot(inquirySnapshot) ? inquirySnapshot : null;
  }

  function inquiryStatus(message) {
    paintParkGuide();
    const cached = readDownloadedInquiry();
    el('inquiry-download-status').textContent = message || (cached
      ? 'Downloaded staging reference · ' + new Date(cached.generated_at).toLocaleString()
        + (navigator.serviceWorker?.controller ? ' · offline page ready' : ' · offline page not yet confirmed')
      : 'No staging reference downloaded. Connect before leaving Wi-Fi.');
  }

  async function boundedInquiryJson(url) {
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),7000);
    try { return await apiJson(url,{cache:'no-store',signal:controller.signal}); }
    finally { clearTimeout(timer); }
  }
  function discardInquiry() {
    const key=inquiryCacheKey();
    if(key)localStorage.removeItem(key);
    inquirySnapshot=null;
  }

  async function refreshInquiry() {
    const key = inquiryCacheKey();
    if (!key || !modeAllowed('inquiry')) return null;
    if (!navigator.onLine) { inquiryStatus(); return readDownloadedInquiry(); }
    if (inquiryRequest?.key===key) return inquiryRequest.promise;
    const year = seasonYear();
    const button = el('inquiry-refresh');
    button.disabled = true;
    const promise = (async()=>{
      try {
        const data=await boundedInquiryJson('../api/setup/movements/inquiry-snapshot?season_year='+year);
        if (key!==inquiryCacheKey()) return null;
        if (!validSnapshot(data.snapshot)) {
          discardInquiry();
          throw new Error('Staging reference identity is not verified.');
        }
        // Do not report downloaded if durable browser storage fails.
        localStorage.setItem(key,JSON.stringify(data.snapshot));
        referenceUnavailable = false;
        inquirySnapshot = data.snapshot;
        inquiryStatus();
        return inquirySnapshot;
      } catch (error) {
        if (key!==inquiryCacheKey()) return null;
        if (error.httpStatus && error.httpStatus<500) {
          localStorage.removeItem(key);
          inquirySnapshot = null;
          inquiryStatus('Staging reference unavailable · ' + error.message);
          return null;
        }
        referenceUnavailable = true;
        const saved = readDownloadedInquiry();
        inquiryStatus(saved ? 'Server unavailable · downloaded reference from '+new Date(saved.generated_at).toLocaleString()
          : 'Download failed · connect before leaving Wi-Fi.');
        return saved;
      } finally {
        button.disabled = false;
        if (inquiryRequest?.key===key) inquiryRequest=null;
      }
    })();
    inquiryRequest={key,promise};
    return promise;
  }

  // #516 Route is guidance only. Never write it into location evidence.
  function parkRoute(unit) {
    if (!unit) return ['Destination unavailable', 'Refresh the staging reference on Wi-Fi or ask a manager.'];
    if (unit.route === 'HOLD') return ['HOLD · Do not move', unit.route_note || 'Check with a manager.'];
    const names = rows => [...new Set((rows || []).map(s => s?.stage_name).filter(Boolean))];
    const stops = names(unit.stops);
    const linked = names(unit.stages);
    if (unit.route === 'SHARED' || (!stops.length && linked.length > 1)) {
      return ['Confirm next stop with the Captain', (stops.length ? stops : linked).join(' / ')];
    }
    if (unit.stops?.length && !unit.stops[0]?.stage_name) {
      return ['Next stop unknown', 'Confirm the destination with a manager.'];
    }
    // The Inquiry projection puts a selected override before all planned stops.
    if (stops.length) return ['Next stop · ' + stops[0],
      stops.length > 1 ? 'Also needed at ' + stops.slice(1).join(' / ') : ''];
    if (linked.length) return ['Packing Stage · ' + linked[0], 'No scheduled stop. Confirm before moving.'];
    return ['No destination assigned', 'Ask a manager before moving.'];
  }

  function setParkGuide(identity) {
    parkGuideIdentity = identity;
    paintParkGuide();
  }

  function paintParkGuide() {
    const panel = el('park-destination');
    if (!panel) return;
    const identity = parkGuideIdentity;
    panel.hidden = !identity || !parkStaging() || !modeAllowed('inquiry') || trainingMode;
    el('park-help').hidden = !parkStaging() || !panel.hidden;
    const snapshot = panel.hidden ? null : readDownloadedInquiry();
    const unit = snapshot?.items.find(u => Number(u.container_id) === Number(identity.asset_id));
    el('inquiry-download').hidden = movementMode.value !== 'inquiry' &&
      (!parkStaging() || Boolean(unit));
    if (panel.hidden) {
      for (const id of ['park-unit', 'park-target', 'park-route-detail', 'park-route-time']) {
        if (el(id)) el(id).textContent = '';
      }
      return;
    }
    const [heading, detail] = parkRoute(unit);
    el('park-unit').textContent = 'C' + String(identity.asset_id).padStart(3, '0') +
      (unit?.description ? ' · ' + unit.description : '');
    el('park-target').textContent = heading;
    el('park-route-detail').textContent = detail;
    el('park-route-time').textContent = snapshot
      ? (!navigator.onLine || referenceUnavailable ? 'Offline copy · ' : 'Downloaded · ') +
        new Date(snapshot.generated_at).toLocaleString() + ' · Record where it stands now.'
      : 'Record the actual location only.';
  }

  function stagingReferenceHtml(unit,snapshot) {
    if (!unit) return '<p>Packing Stages unavailable. Refresh staging reference while connected.</p>';
    const esc=escapeHtml;
    const names=(unit.stages||[]).map(s=>s.stage_name);
    const stops=(unit.stops||[]).map(s=>esc(s.stage_name||'Unknown Stage')+
      (s.delivery_date?' · deliver '+esc(s.delivery_date):'')+(s.needed_date?' · work '+esc(s.needed_date):''));
    return '<section><strong>Downloaded packing destinations · '+esc(new Date(snapshot.generated_at).toLocaleString())+
      '</strong><h3>'+ (unit.route==='HOLD'?'HOLD · do not deliver as an empty':names.length===1?esc(names[0]):names.length?'Multiple packing Stages':'Packing Stage unknown')+'</h3>'+
      (unit.route_note?'<p>'+esc(unit.route_note)+'</p>':'')+
      (names.length>1?'<ul>'+names.map(s=>'<li>'+esc(s)+'</li>').join('')+'</ul><p>Confirm the next actual Stage with the Captain.</p>':'')+
      (stops.length?'<p>Planned stops (not current location)</p><ul>'+stops.map(s=>'<li>'+s+'</li>').join('')+'</ul>':
        '<p>No scheduled/override stop. Stage links are packing context only.</p>')+
      '</section>';
  }

  // Read/export is separate from replay. A non-manager can only download
  // their own records; cross-account queue recovery requires Manager access.
  async function reviewQueue() {
    if (trainingMode || !access) return;
    const panel=el('queue-review');
    try {
      const all=await queueRows();
      panel.hidden=!all.length;
      const own=String(access.authenticated_email||'').trim().toLowerCase();
      const rows=all.filter(r=>access.can_manage_setup || (own && String(r.captured_operator_email||'').trim().toLowerCase()===own));
      el('queue-review-status').textContent=all.length+' pending · '+rows.length+' available to this operator. No records removed by export.';
      el('queue-export').disabled=!rows.length;
      el('queue-review-rows').innerHTML=rows.map(r=>'<p><strong>'+escapeHtml(r.asset_type)+':'+escapeHtml(r.asset_id)+'</strong> · Show '+escapeHtml(r.season_year)+' · '+escapeHtml(r.occurred_at)+
        '<br>'+escapeHtml(r.last_error||r.queue_status||'Pending')+'<br>'+escapeHtml(r.client_event_id)+'</p>').join('');
      return rows;
    }catch(error){panel.hidden=false;el('queue-review-status').textContent='Queue review failed · '+error.message;}
  }

  el('queue-export').onclick=async()=>{
    const rows=await reviewQueue();
    if (!rows?.length) return;
    const backup={exported_at:new Date().toISOString(),origin:location.origin,database:DB_NAME,store:STORE_NAME,count:rows.length,rows};
    const url=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=url;a.download='MSB-OfflineQueue-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
    document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    el('queue-review-status').textContent='Backup requested · '+rows.length+' original records. Verify the saved file; queue unchanged.';
  };
  el('queue-retry').onclick=()=>void syncQueue();
  el('inquiry-refresh').onclick=()=>void refreshInquiry();

  // #512: preference is explicit, not Bluetooth pairing detection.
  const preference=el('scan-preference');
  function showInputPreference() {
    const hid=preference.value==='HID_SCAN';
    scannerToggle.classList.toggle('primary',hid);
    cameraToggle.classList.toggle('primary',!hid);
    const first=hid?scannerToggle:cameraToggle, status=hid?scannerStatus:cameraStatus;
    first.parentElement.prepend(first,status);
  }
  function configureInputPreference() {
    preference.value=localStorage.getItem(INPUT_PREFERENCE_KEY)==='HID_SCAN'?'HID_SCAN':'CAMERA_SCAN';
    preference.onchange=()=>{localStorage.setItem(INPUT_PREFERENCE_KEY,preference.value);showInputPreference();};
    showInputPreference();
  }
  function notePhysicalInput(method,identity) {
    if (!['HID_SCAN','CAMERA_SCAN'].includes(method)) return;
    preference.value=method;preference.onchange();
    el('last-scan-input').textContent=(method==='HID_SCAN'?'Handheld / keyboard input':'Camera')+
      ' received '+identity+' · '+new Date().toLocaleTimeString();
  }

  // #171/#88: The operational drop picker consumes approved maintained
  // PostgreSQL waypoint identities. Do not derive it from the old October 3
  // fixed Stage JSON. Preserve the existing Setup event/partial-unload workflow.
  function normalizeSiteReference(snapshot) {
    if (!snapshot || snapshot.data_mode !== 'postgres'
        || snapshot.format_version !== 1 || !Array.isArray(snapshot.waypoints)
        || !snapshot.sources?.gpx?.sha256) {
      throw new Error('No accepted maintained GPX reference available');
    }
    const points = snapshot.waypoints.filter(point => {
      const coords = point.geometry?.coordinates;
      return Number.isInteger(Number(point.id))
        && String(point.label || '').trim()
        && point.geometry?.type === 'Point'
        && Array.isArray(coords) && coords.length >= 2
        && Number.isFinite(Number(coords[0])) && Number.isFinite(Number(coords[1]));
    }).map(point => ({
      reference_id: 'site-waypoint:' + point.id,
      name: String(point.label).trim(),
      latitude: Number(point.geometry.coordinates[1]),
      longitude: Number(point.geometry.coordinates[0]),
      waypoint_type: point.type || ''
    }));
    if (!points.length) throw new Error('Maintained GIS has no eligible waypoint positions');
    // No hardcoded Stage list: the reviewed GPX/DB supplies the actual labels.
    return {
      version: 'postgres:' + snapshot.revision + ':' + snapshot.sources.gpx.sha256,
      source: 'Maintained PostgreSQL GIS / accepted GPX',
      points,
      accepted_gpx_sha256: snapshot.sources.gpx.sha256
    };
  }

  async function loadReferenceSet() {
    let source = 'live PostgreSQL';
    let failure = null;
    try {
      const response = await fetch('../api/setup/locate/references', {
        cache: 'no-store', credentials: 'same-origin'
      });
      if (!response.ok) throw new Error('GIS reference HTTP ' + response.status);
      const snapshot = await response.json();
      referenceSet = normalizeSiteReference(snapshot);
      localStorage.setItem(REFERENCE_CACHE_KEY, JSON.stringify({
        saved_at: new Date().toISOString(), data: referenceSet
      }));
    } catch (error) {
      failure = error;
      source = 'offline accepted-GPX cache';
      referenceSet = null;
      try {
        const cached = JSON.parse(localStorage.getItem(REFERENCE_CACHE_KEY) || 'null');
        if (cached?.data?.accepted_gpx_sha256 && Array.isArray(cached.data.points)
            && cached.data.points.length) referenceSet = cached.data;
      } catch (_ignore) { /* Invalid cache is not authoritative. */ }
    }
    if (!referenceSet) {
      setupReferenceStatus = 'CURRENT GIS DROP LOCATIONS UNAVAILABLE: '
        + (failure?.message || 'No accepted reference cache')
        + '. Do not substitute a stale waypoint. Existing manual note/GPS evidence remains available.';
    } else setupReferenceStatus = 'Reference set ' + referenceSet.version
      + ' · ' + referenceSet.points.length + ' waypoints · ' + source
      + (source.startsWith('offline') ? ' · CACHED / freshness not verified' : '')
      + '. Saved GPS and named movement evidence remain separate.';
    // A late GIS response must never replace the operator's Stage selection.
    if (!parkStaging()) populateReferenceSelect();
  }

  function referencePoints() {
    return Array.isArray(referenceSet && referenceSet.points) ? referenceSet.points : [];
  }

  // Park Staging uses the shared Stage catalog, never electrical waypoints.
  // Keep coordinate evidence independent of the operator's named location.
  async function loadParkStages() {
    const request = ++stageRequest;
    knownReference.innerHTML = '<option value="">Loading Stages…</option>';
    referenceStatus.textContent = 'Loading park Stages…';
    try {
      const data = await apiJson('../api/setup/stages', {cache:'no-store'});
      if (request !== stageRequest || !parkStaging()) return;
      const names = new Set((data.stages || []).map(s=>s.stage_name?.trim()).filter(Boolean));
      if (!names.size) throw new Error('No Stages');
      knownReference.innerHTML = '<option value="">Choose the current Stage</option>';
      for (const name of names) knownReference.appendChild(new Option(name,name));
      referenceStatus.textContent = 'Select the actual Stage or enter a location below.';
    } catch (_) {
      if (request !== stageRequest || !parkStaging()) return;
      knownReference.innerHTML = '<option value="">Stages unavailable · use GPS or a note</option>';
      referenceStatus.textContent = 'Stage list unavailable. Confirm GPS or enter the location.';
    }
  }

  function populateReferenceSelect() {
    referenceStatus.textContent = setupReferenceStatus;
    knownReference.innerHTML = '<option value="">No named location confirmed</option>';
    referencePoints().forEach(function (point) {
      const option = document.createElement('option');
      option.value = point.name;
      option.textContent = point.name;
      knownReference.appendChild(option);
    });
  }

  function toRad(value) {
    return value * Math.PI / 180;
  }

  function distanceFeet(lat1, lon1, lat2, lon2) {
    const radiusFt = 20902260.958;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return radiusFt * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function currentGpsSnapshot() {
    if (watchId === null || !latestPosition) return null;
    const fixAt = Number(latestPosition.timestamp);
    const ageMs = Math.max(0, Date.now() - fixAt);
    if (ageMs > GPS_CURRENT_MS) return null;
    return {
      latitude: latestPosition.coords.latitude,
      longitude: latestPosition.coords.longitude,
      accuracy_m: latestPosition.coords.accuracy,
      fix_at: new Date(fixAt).toISOString(),
      fix_age_ms: Math.round(ageMs)
    };
  }

  function rankedReferences(snapshot) {
    if (!snapshot || parkStaging()) return [];
    return referencePoints().map(function (point) {
      return {
        name: point.name,
        distance_ft: distanceFeet(snapshot.latitude, snapshot.longitude, point.latitude, point.longitude)
      };
    }).sort(function (a, b) { return a.distance_ft - b.distance_ft; });
  }

  function renderGps() {
    if (watchId === null) {
      gpsState.textContent = 'GPS OFF';
      gpsToggle.textContent = 'Start GPS';
      gpsCandidates.textContent = 'GPS is off. Start it when location evidence is needed.';
      gpsCandidateButtons.innerHTML = '';
      renderRecordReadiness();
      return;
    }

    gpsToggle.textContent = 'Stop GPS';
    const snapshot = currentGpsSnapshot();
    if (!snapshot) {
      gpsState.textContent = latestPosition ? 'GPS STALE — waiting for current fix' : 'GPS acquiring…';
      gpsCandidates.textContent = 'Waiting for a current GPS fix…';
      gpsCandidateButtons.innerHTML = '';
      renderRecordReadiness();
      return;
    }

    const accuracyFt = Number(snapshot.accuracy_m || 0) * 3.280839895;
    gpsState.textContent = 'GPS ±' + accuracyFt.toFixed(0) + ' ft · fix '
      + (snapshot.fix_age_ms / 1000).toFixed(1) + ' sec old';

    const ranked = rankedReferences(snapshot).slice(0, 3);
    gpsCandidates.textContent = ranked.length
      ? 'Nearest: ' + ranked.map(function (item) {
          return item.name + ' ' + item.distance_ft.toFixed(0) + ' ft';
        }).join(' · ')
      : parkStaging() ? 'GPS fix available. Choose a Stage if known.' : 'Raw GPS fix available; no named reference set is loaded.';

    gpsCandidateButtons.innerHTML = '';
    ranked.forEach(function (item, rank) {
      const button = document.createElement('button');
      button.type = 'button';
      // Relative rank only: no distance threshold or automatic placement claim.
      button.className = rank === 0 ? 'location-nearest-first' : 'location-nearest-alternative';
      button.textContent = (rank === 0 ? 'Nearest: ' : 'Alternative: ') + item.name + ' · ' + item.distance_ft.toFixed(0) + ' ft';
      button.addEventListener('click', function () {
        knownReference.value = item.name;
        const stage = placementStages().find(row => String(row.stage_key) === item.name.split('-')[0]);
        if (needsDisplayPlacement() && displayPlacement === 'YES' && stage) {
          confirmPlacementStage(stage.stage_id);
          renderDisplayPlacement();
        }
        renderRecordReadiness();
        restoreScannerCapture();
      });
      gpsCandidateButtons.appendChild(button);
    });
    renderRecordReadiness();
  }

  function startGps() {
    if (watchId !== null) return;
    if (!navigator.geolocation) {
      setFeedback('warning', 'GPS is not available in this browser.');
      return;
    }
    latestPosition = null;
    watchId = navigator.geolocation.watchPosition(
      function (position) {
        latestPosition = position;
        renderGps();
      },
      function (error) {
        setFeedback('warning', 'GPS unavailable — ' + (error.message || error));
        stopGps();
      },
      {enableHighAccuracy: true, maximumAge: 0, timeout: 15000}
    );
    renderGps();
  }

  function stopGps() {
    if (watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
    }
    watchId = null;
    latestPosition = null;
    renderGps();
  }

  function destinationNote() {
    if (parkStaging()) {
      return [knownReference.value,locationNote.value].map(v=>String(v||'').trim()).filter(Boolean).join(' · ') || null;
    }
    return String(locationNote.value || '').trim()
      || String(knownReference.value || '').trim()
      || null;
  }

  function currentLocationEvidence() {
    const reference = String(knownReference.value || '').trim();
    const note = String(locationNote.value || '').trim();
    const gps = currentGpsSnapshot();

    const stage = needsDisplayPlacement() && displayPlacement === 'YES'
      && placementStages().find(row => Number(row.stage_id) === placementStageId);
    if (stage) {
      return {
        ready: true,
        label: stage.stage_key + ' · ' + stage.stage_name,
        detail: 'Actual Stage confirmed' + (gps ? ' · GPS ±' + Math.round(Number(gps.accuracy_m || 0) * 3.280839895) + ' ft' : '')
      };
    }

    if (note) {
      const context = [];
      if (reference) context.push('named reference ' + reference + ' confirmed');
      if (gps) context.push('GPS ±' + Math.round(Number(gps.accuracy_m || 0) * 3.280839895) + ' ft');
      return {
        ready: true,
        label: note,
        detail: context.length ? 'Location note · ' + context.join(' · ') : 'Location note'
      };
    }
    if (reference) {
      return {
        ready: true,
        label: reference,
        detail: gps
          ? 'Named reference confirmed · GPS ±' + Math.round(Number(gps.accuracy_m || 0) * 3.280839895) + ' ft'
          : 'Named reference confirmed'
      };
    }
    if (gps) {
      return {
        ready: true,
        label: 'current GPS',
        detail: 'Current GPS ±' + Math.round(Number(gps.accuracy_m || 0) * 3.280839895) + ' ft'
      };
    }
    return {
      ready: false,
      label: null,
      detail: 'Location needed — start GPS, confirm a named reference, or enter a location note.'
    };
  }

  // Selecting a Stage is evidence for the next scan, never a move on its own.
  // Both review buttons use the same confirmation and the same movement writer.
  // Keep the Stage and its review action above the fixed record bar. A long
  // packing history must not take over the viewport during a park move.
  function showParkControls() {
    if (!parkStaging() || !pendingIdentity || reviewing || recording) return;
    const top = document.querySelector('.compact-status-shell')?.offsetHeight || 0;
    const guide = el('park-destination');
    const target = guide && !guide.hidden ? guide : knownReference.closest('label') || knownReference;
    window.scrollBy(0, target.getBoundingClientRect().top - top - 16);
  }

  function renderParkStep() {
    const stage = knownReference.value;
    const panel = el('park-next');
    panel.hidden = !parkStaging() || !stage;
    if (panel.hidden) return;
    const button = el('park-review');
    button.hidden = !pendingIdentity;
    button.disabled = recordHere.disabled;
    button.textContent = recordHere.textContent;
    el('park-next-text').textContent = pendingIdentity
      ? pendingIdentity.identity + ' → ' + stage + ' · Location only. No scheduled task required.'
      : stage + ' selected. Scan the Container or Kit now, or type its label above and press Enter or tap Use. Nothing recorded yet.';
  }

  function renderRecordReadiness() {
    if (!recordHere || !reviewLocation) return;
    if (!pendingIdentity) {
      recordHere.disabled = true;
      recordHere.textContent = trainingMode ? 'Choose a location first' : 'Choose a location first';
      reviewLocation.className = 'review-location blocked';
      reviewLocation.textContent = 'Location needed — scan or choose an asset first.';
      renderParkStep();
      return;
    }

    const evidence = currentLocationEvidence();
    const decisionReady = containerDecisionReady();
    renderSelectionSummary();
    recordHere.disabled = recording || reviewing || !evidence.ready || !decisionReady
      || (needsDisplayPlacement() && (displayPlacement !== 'YES' || !placementStageId))
      || (pendingIdentity.asset_type === 'DISPLAY' && pendingStateRow && pendingStateRow.can_detach === false);
    if (pendingIdentity.asset_type === 'CONTAINER') {
      returnHome.hidden = parkStaging() || protectedContainer() || contentsView !== 'CONTENTS';
      returnHome.disabled = recording || reviewing || contentsDecision !== 'EMPTY' || !pendingContents
        || !pendingContents.reconciliation_allowed || !pendingContents.home_location_code;
    }
    reviewLocation.className = 'review-location ' + (evidence.ready ? 'ready' : 'blocked');

    if (evidence.ready) {
      reviewLocation.innerHTML = '<strong>Location confirmed:</strong> '
        + escapeHtml(evidence.label)
        + '<div class="muted">' + escapeHtml(evidence.detail) + '</div>';
      recordHere.textContent = (trainingMode ? 'Review test' : 'Review and record')
        + ' · ' + pendingIdentity.identity;
      if (!decisionReady) recordHere.textContent = contentsView === 'UNLOAD'
        ? 'Select Displays removed here' : 'Confirm Container contents first';
    } else {
      reviewLocation.textContent = evidence.detail;
      recordHere.textContent = 'Choose a location first';
    }
    renderParkStep();
  }

  function gpsPayload() {
    const snapshot = currentGpsSnapshot();
    if (!snapshot) return {};
    return {
      gps_latitude: snapshot.latitude,
      gps_longitude: snapshot.longitude,
      gps_accuracy_m: snapshot.accuracy_m,
      gps_fix_at: snapshot.fix_at,
      gps_fix_age_ms: snapshot.fix_age_ms,
      gps_quality: 'UNASSESSED',
      gps_quality_note: null
    };
  }

  function referenceProvenanceNote() {
    if (parkStaging()) return knownReference.value ? 'park_stage=' + knownReference.value : null;
    const version = referenceSet && referenceSet.version ? referenceSet.version : null;
    const reference = String(knownReference.value || '').trim() || null;
    if (!version && !reference) return null;
    const parts = [];
    if (version) parts.push('location_reference_set=' + version);
    if (reference) parts.push('location_reference=' + reference);
    return parts.join('; ');
  }

  function movementPayload(identity, action, captureMethod, unloadedDisplayIds) {
    const payload = {
      season_year: seasonYear(),
      client_event_id: uuid(),
      asset_type: identity.asset_type,
      asset_id: identity.asset_id,
      movement_action: action,
      occurred_at: new Date().toISOString(),
      device_id: deviceId(),
      captured_operator_email: String((access && access.authenticated_email) || '').trim().toLowerCase(),
      capture_method: captureMethod,
      offline_captured: !navigator.onLine,
      destination_location_note: action === 'RETURNED' ? null : destinationNote(),
      notes: action === 'RETURNED' ? null : referenceProvenanceNote(),
      unloaded_display_ids: unloadedDisplayIds || [],
      gps_quality: 'UNASSESSED',
      gps_quality_note: null
    };
    return action === 'RETURNED' ? payload : Object.assign(payload, gpsPayload());
  }

  async function postMovement(payload) {
    if (trainingMode) {
      throw new Error('Training Mode blocks Setup movement writes.');
    }
    const data = await apiJson('../api/setup/movements', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-MSB-Setup-Command': '1'
      },
      body: JSON.stringify(payload)
    });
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
    await refreshQueueState();
  }

  async function sendOrQueue(payload) {
    if (!navigator.onLine || (await queueRows()).length) {
      await queueMovement(payload);
      if (navigator.onLine) void syncQueue();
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

  async function fetchState(identity) {
    const url = '../api/setup/movements/state?season_year=' + encodeURIComponent(seasonYear())
      + '&asset_type=' + encodeURIComponent(identity.asset_type)
      + '&asset_id=' + encodeURIComponent(identity.asset_id);
    const key = 'msb.setup.asset-context.' + seasonYear() + '.' + identity.asset_type + '.' + identity.asset_id;
    let state;
    try {
      const data = await apiJson(url, {cache: 'no-store'});
      state = data.state || null;
      localStorage.setItem(key, JSON.stringify(state));
    } catch (error) {
      if (navigator.onLine) throw error;
      state = JSON.parse(localStorage.getItem(key) || 'null');
      if (!state) throw error;
    }
    const rows = await queueRows().catch(() => []);
    if (identity.asset_type === 'DISPLAY' && state && rows.some(row => row.asset_type === 'DISPLAY' && Number(row.asset_id) === identity.asset_id
        && Number(row.season_year) === seasonYear() && row.movement_action === 'DISPLAY_MOVE'
        && row.queue_status !== 'FAILED')) state.position_mode = 'DETACHED';
    return state;
  }

  function applyQueuedContainerContext(contents, rows, containerId) {
    if (!contents) return null;
    const context = JSON.parse(JSON.stringify(contents));
    // Direct Display scans drain before later Container commands in the same queue.
    const detached = rows.filter(row => row.asset_type === 'DISPLAY' && row.movement_action === 'DISPLAY_MOVE'
      && row.queue_status !== 'FAILED' && Number(row.season_year) === seasonYear()).map(row => Number(row.asset_id));
    context.displays = (context.displays || []).filter(display => !detached.includes(Number(display.display_id)));
    const queued = rows.filter(row => row.asset_type === 'CONTAINER'
      && Number(row.asset_id) === Number(containerId) && Number(row.season_year) === seasonYear())
      .sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
    for (const row of queued) {
      if (row.queue_status === 'FAILED') {
        context.reconciliation_allowed = false;
        context.queue_conflict = true;
        break;
      }
      if (context.last_movement_at && Date.parse(row.occurred_at) <= Date.parse(context.last_movement_at)) continue;
      const decision = row.reconciliation;
      if (decision && (decision.decision === 'EMPTY' || decision.identify_remaining)) {
        const remaining = decision.remaining_display_ids || [];
        context.displays = (context.displays || []).filter(display => remaining.includes(Number(display.display_id)));
      } else if ((row.unloaded_display_ids || []).length) {
        context.displays = (context.displays || []).filter(display => !row.unloaded_display_ids.includes(Number(display.display_id)));
      }
      const previous = context.prior_location;
      context.prior_location = {
        event_type: row.movement_action, occurred_at: row.occurred_at,
        destination_location_note: row.destination_location_note,
        named_context: row.movement_action === 'RETURNED' ? null :
          (row.destination_location_note || (previous && previous.named_context)),
        gps_latitude: row.gps_latitude, gps_longitude: row.gps_longitude, gps_accuracy_m: row.gps_accuracy_m
      };
      context.last_movement_event_id = null;
      context.prior_client_event_id = row.client_event_id;
      context.movement_status = row.movement_action + ' · queued offline';
      context.last_movement_at = row.occurred_at;
    }
    // The original Stage groups must reflect locally queued detachments too.
    const remainingIds = new Set((context.displays || []).map(display => Number(display.display_id)));
    context.groups = (context.groups || []).map(group => {
      const displays = (group.displays || []).filter(display => remainingIds.has(Number(display.display_id)));
      return Object.assign({}, group, {displays, display_ids: displays.map(display => Number(display.display_id)), display_count: displays.length});
    }).filter(group => group.display_count > 0);
    return context;
  }

  async function fetchContainerContents(containerId) {
    const url = '../api/setup/movements/container-contents?season_year=' + encodeURIComponent(seasonYear())
      + '&container_id=' + encodeURIComponent(containerId);
    const key = 'msb.setup.container-context.' + seasonYear() + '.' + containerId;
    try {
      const data = await apiJson(url, {cache: 'no-store'});
      localStorage.setItem(key, JSON.stringify(data.container));
      return applyQueuedContainerContext(data.container || null, await queueRows().catch(() => []), containerId);
    } catch (error) {
      if (navigator.onLine) throw error;
      const cached = localStorage.getItem(key);
      if (!cached) throw error;
      return applyQueuedContainerContext(JSON.parse(cached), await queueRows(), containerId);
    }
  }

  // Keep the current scan's packing evidence separate from movement controls.
  // A cached context must never send a crew to a stale stop.
  const packingPanel = el('packing-progress');
  function packingNotice(pack) {
    if (!pack) return '';
    const id = n => 'C' + String(n).padStart(3,'0');
    if (pack.kit) return '<p><strong>' + id(pack.container_id) +
      ' · Not ready for pickup</strong> · Check the kit in Pack with the Captain.</p>';
    return packingStops(pack,null,[],d => pack.seen.includes(d) &&
      !(pack.holds||[]).some(h=>h.id===d),escapeHtml,id).html;
  }

  function clearPackingPanel() {
    packingPanel.hidden = true;
    packingPanel.textContent = '';
  }

  function clearPending() {
    setParkGuide(null);
    clearPackingPanel();
    selectionGeneration += 1;
    contentsDecision = null;
    identifyRemaining = false;
    remainingMode = null;
    unloadedHereDisplayIds = new Set();
    contentsView = 'CONTENTS';
    remainingDisplayIds = null;
    remainingSearch = '';
    displayPlacement = null;
    placementStageId = null;
    pendingIdentity = null;
    pendingCaptureMethod = 'HID_SCAN';
    pendingContents = null;
    pendingStateRow = null;
    pendingPanel.hidden = true;
    pendingTitle.textContent = '';
    pendingState.textContent = '';
    if (homeLocationReview) {
      homeLocationReview.hidden = true;
      homeLocationReview.textContent = '';
    }
    unloadGroups.innerHTML = '';
    returnHome.hidden = true;
    returnHome.disabled = false;
    returnHome.textContent = trainingMode ? 'Test Return Home' : 'Returned to Home Location';
    renderScannerLayoutState();
    renderRecordReadiness();
  }

  function currentDisplays() {
    return pendingContents && Array.isArray(pendingContents.displays) ? pendingContents.displays : [];
  }

  function protectedContainer() {
    // A failed offline command also disables reconciliation; that is not a
    // protected physical object and must never bypass the contents question.
    return Boolean(pendingContents && pendingContents.reconciliation_allowed === false
      && !pendingContents.queue_conflict);
  }

  function containerDecisionReady() {
    if (!pendingIdentity || pendingIdentity.asset_type !== 'CONTAINER') return true;
    if (parkStaging() || protectedContainer()) return true;
    if (contentsView === 'UNLOAD') return selectedUnloadedDisplayIds().length > 0;
    if (contentsDecision === 'EMPTY') return Boolean(pendingContents && pendingContents.reconciliation_allowed);
    if (contentsDecision === 'NOT_SURE') return true;
    return contentsDecision === 'NOT_EMPTY' && (remainingMode === 'UNKNOWN'
      || (identifyRemaining && selectedRemainingDisplayIds().length > 0));
  }

  function selectableUnloadGroups() {
    if (!pendingContents || !pendingContents.reconciliation_allowed) return [];
    const attached = new Set(currentDisplays().map(display => Number(display.display_id)));
    return (pendingContents.groups || []).filter(group => group.bulk_selectable).map(group => {
      const ids = (group.display_ids || []).map(Number).filter(id => attached.has(id));
      return Object.assign({}, group, {display_ids: ids,
        displays: (group.displays || []).filter(display => ids.includes(Number(display.display_id)))});
    }).filter(group => group.display_ids.length > 0);
  }

  function selectedUnloadedDisplayIds() {
    // Only the explicit physical-removal view can contribute detachment IDs.
    if (contentsView !== 'UNLOAD') return [];
    const allowed = new Set(selectableUnloadGroups().flatMap(group => group.display_ids));
    return Array.from(unloadedHereDisplayIds).filter(id => allowed.has(id));
  }

  function selectUnloadHere(ids, checked) {
    if (contentsView !== 'UNLOAD') return;
    ids.forEach(id => checked ? unloadedHereDisplayIds.add(Number(id)) : unloadedHereDisplayIds.delete(Number(id)));
    // Direct observation and prior-location inference are mutually exclusive.
    contentsDecision = null;
    identifyRemaining = false;
    remainingMode = null;
    remainingDisplayIds = null;
    // Do not rebuild rows on a checkbox change: expanded names and focus stay put.
    unloadGroups.querySelectorAll('input[data-display-ids]').forEach(input => {
      input.checked = String(input.dataset.displayIds).split(',').map(Number)
        .every(id => unloadedHereDisplayIds.has(id));
    });
    renderRecordReadiness();
  }

  function setAllUnloadGroups(checked) {
    unloadedHereDisplayIds = new Set();
    selectUnloadHere(selectableUnloadGroups().flatMap(group => group.display_ids), checked);
  }

  function appendNames(parent, title, rows) {
    const details = document.createElement('details');
    details.className = 'display-names';
    const summary = document.createElement('summary');
    summary.textContent = title + ' · ' + rows.length + ' Displays';
    const names = document.createElement('ul');
    rows.forEach(row => {
      const item = document.createElement('li');
      item.textContent = row.display_name;
      names.appendChild(item);
    });
    details.appendChild(summary);
    details.appendChild(names);
    parent.appendChild(details);
  }

  function switchContentsView(view) {
    // Legacy callers cannot reopen the old location-only shortcut.
    if (view === 'DROP') view = 'CONTENTS';
    if (recording || reviewing || !['UNLOAD', 'CONTENTS'].includes(view)) return;
    if (view === 'UNLOAD' && (!pendingContents || !pendingContents.reconciliation_allowed)) return;
    contentsView = view;
    unloadedHereDisplayIds = new Set();
    contentsDecision = null;
    identifyRemaining = false;
    remainingMode = null;
    remainingDisplayIds = null;
    remainingSearch = '';
    renderContentsDecision();
    renderRecordReadiness();
  }

  function renderUnloadHere() {
    const heading = document.createElement('h3');
    heading.textContent = 'Which Displays were physically removed?';
    unloadGroups.appendChild(heading);
    const prompt = document.createElement('p');
    prompt.textContent = 'Select only Stage groups physically removed from this Container here. Taking the loaded Container off a truck does not remove its Displays.';
    unloadGroups.appendChild(prompt);
    const actions = document.createElement('div');
    actions.className = 'group-actions';
    [['All listed Stage groups were removed', true], ['Clear selected groups', false]].forEach(([text, checked]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.addEventListener('click', () => setAllUnloadGroups(checked));
      actions.appendChild(button);
    });
    unloadGroups.appendChild(actions);
    selectableUnloadGroups().forEach(group => {
      const card = document.createElement('div');
      card.className = 'unload-card';
      const label = document.createElement('label');
      label.className = 'unload-group';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.displayIds = group.display_ids.join(',');
      input.checked = group.display_ids.every(id => unloadedHereDisplayIds.has(id));
      input.addEventListener('change', () => selectUnloadHere(group.display_ids, input.checked));
      const span = document.createElement('span');
      span.innerHTML = '<strong>' + escapeHtml(group.label) + '</strong><br>'
        + group.display_ids.length + ' Display' + (group.display_ids.length === 1 ? '' : 's');
      label.appendChild(input);
      label.appendChild(span);
      card.appendChild(label);
      // Names stay available without making a whole Stage's contents a checkbox target.
      appendNames(card, 'Show Displays', group.displays);
      unloadGroups.appendChild(card);
    });
    (pendingContents.groups || []).filter(group => !group.bulk_selectable).forEach(group => {
      const warning = document.createElement('div');
      warning.className = 'group-warning';
      const text = document.createElement('p');
      text.textContent = group.label + ' — scan these Displays individually';
      warning.appendChild(text);
      appendNames(warning, 'Show Displays', group.displays || []);
      unloadGroups.appendChild(warning);
    });
  }

  function selectedRemainingDisplayIds() {
    // Selection belongs to the asset, not to the filtered/visible DOM rows.
    const selected = remainingDisplayIds || new Set(currentDisplays().map(row => Number(row.display_id)));
    return currentDisplays().map(row => Number(row.display_id)).filter(id => selected.has(id));
  }

  function renderSelectionSummary() {
    if (!selectionSummary || !pendingIdentity) return;
    selectionSummary.innerHTML = '';
    const text = document.createElement('strong');
    const count = currentDisplays().length;
    const unloaded = selectedUnloadedDisplayIds();
    if (pendingIdentity.asset_type !== 'CONTAINER') {
      text.textContent = pendingIdentity.identity + ' · ' + (pendingStateRow && pendingStateRow.label || 'Display');
    } else if (parkStaging()) {
      text.textContent = pendingIdentity.identity + ' · Park Staging · location only';
    } else if (unloaded.length) {
      text.textContent = unloaded.length + ' removed HERE · ' + (count - unloaded.length) + ' staying';
    } else if (identifyRemaining) {
      const remaining = selectedRemainingDisplayIds().length;
      text.textContent = remaining === count
        ? 'All ' + count + ' last recorded Displays still here · Container moves only'
        : remaining + ' staying · ' + (count - remaining) + ' removed at PRIOR location';
    } else if (contentsDecision === 'EMPTY') {
      text.textContent = count + ' removed at PRIOR location · Confirmed Empty';
    } else if (protectedContainer()) {
      text.textContent = 'Display stays with its Container · location only';
    } else if (contentsDecision === 'NOT_SURE' || remainingMode === 'UNKNOWN') {
      text.textContent = 'Location only · contents flagged for later review';
    } else if (contentsView === 'CONTENTS') {
      text.textContent = contentsDecision === 'NOT_EMPTY'
        ? 'Confirm all still here, identify remaining names, or flag for review'
        : 'Answer Empty / Not Empty / Not Sure';
    } else {
      text.textContent = 'Select Displays physically removed before recording';
    }
    selectionSummary.appendChild(text);
    const location = document.createElement('div');
    location.className = 'selection-location';
    location.textContent = unloaded.length ? 'HERE: ' + (currentLocationEvidence().label || 'Choose a location')
      : (contentsDecision === 'EMPTY' || (identifyRemaining && selectedRemainingDisplayIds().length < count)) ? 'PRIOR: ' + priorLocationText()
      : currentLocationEvidence().label || 'Choose a location';
    selectionSummary.appendChild(location);
    if (unloaded.length) {
      const selected = document.createElement('div');
      selected.className = 'selected-stage-strip';
      selectableUnloadGroups().filter(group => group.display_ids.every(id => unloadedHereDisplayIds.has(id))).forEach(group => {
        const chip = document.createElement('span');
        chip.textContent = group.label;
        selected.appendChild(chip);
      });
      selectionSummary.appendChild(selected);
    }
  }

  function renderRemainingList(list) {
    list.innerHTML = '';
    const matching = currentDisplays().filter(row => row.display_name.toLowerCase().includes(remainingSearch.toLowerCase()));
    matching.forEach(row => {
      const label = document.createElement('label');
      label.className = 'unload-group';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.displayId = row.display_id;
      input.checked = selectedRemainingDisplayIds().includes(Number(row.display_id));
      input.addEventListener('change', () => {
        const id = Number(row.display_id);
        input.checked ? remainingDisplayIds.add(id) : remainingDisplayIds.delete(id);
        renderRecordReadiness();
      });
      const name = document.createElement('span');
      name.textContent = row.display_name;
      label.appendChild(input);
      label.appendChild(name);
      list.appendChild(label);
    });
    if (!matching.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No matching Display Names. Selections are preserved.';
      list.appendChild(empty);
    }
  }

  function reconciliationPayload() {
    if (selectedUnloadedDisplayIds().length) throw new Error('Review the selected unload at the current location, or clear it before reconciling earlier unloads.');
    if (!contentsDecision) throw new Error('Choose Empty, Not Empty, or Not Sure first.');
    const result = {decision: contentsDecision, identify_remaining: identifyRemaining};
    if (contentsDecision === 'EMPTY' || identifyRemaining) {
      if (!pendingContents || !pendingContents.reconciliation_allowed) {
        throw new Error('Contents cannot be reconciled for this item. Choose Not Sure to record location only.');
      }
      result.prior_event_id = pendingContents.last_movement_event_id || null;
      if (pendingContents.prior_client_event_id) result.prior_client_event_id = pendingContents.prior_client_event_id;
      result.expected_display_ids = currentDisplays().map(row => Number(row.display_id));
      result.remaining_display_ids = identifyRemaining
        ? selectedRemainingDisplayIds()
        : [];
      if (identifyRemaining && !result.remaining_display_ids.length) {
        throw new Error('Not Empty requires at least one Display Name still present. Otherwise choose Empty.');
      }
    }
    if (!containerDecisionReady()) throw new Error('Confirm all still here, identify remaining Display Names, or choose Not Sure.');
    if (contentsDecision === 'NOT_SURE' || remainingMode === 'UNKNOWN') {
      // Freeze the evidence available at this stop in the existing event notes.
      // This is review context, not a claim of physical contents or a repair.
      const prior = pendingContents && pendingContents.prior_location;
      result.review_context = {
        context_available: Boolean(pendingContents),
        prior_event_id: pendingContents && pendingContents.last_movement_event_id || null,
        prior_client_event_id: pendingContents && pendingContents.prior_client_event_id || null,
        expected_displays: currentDisplays().map(row => ({display_id: Number(row.display_id), display_name: row.display_name})),
        prior_observation: prior ? Object.fromEntries([
          'setup_movement_event_id', 'client_event_id', 'event_type', 'occurred_at', 'received_at',
          'destination_stage_id', 'destination_location_note', 'named_context', 'named_context_event_id',
          'gps_latitude', 'gps_longitude', 'gps_accuracy_m', 'gps_fix_at', 'gps_fix_age_ms', 'gps_quality'
        ].filter(key => prior[key] !== undefined).map(key => [key, prior[key]])) : null
      };
    }
    return result;
  }

  function priorLocationText() {
    const prior = pendingContents && pendingContents.prior_location;
    if (!prior || prior.event_type === 'RETURNED'
        || prior.named_context === pendingContents.home_location_code) return 'Prior removal location unresolved';
    let text = prior.named_context || prior.destination_location_note ||
      (prior.destination_stage_id ? 'previous recorded Stage' : 'previous GPS observation');
    if (prior.gps_accuracy_m != null) text += ' · ±' + Math.round(Number(prior.gps_accuracy_m) / 0.3048) + ' ft';
    return text + ' · observed ' + prior.occurred_at;
  }

  function chooseRemaining(mode) {
    if (recording || reviewing || contentsDecision !== 'NOT_EMPTY') return;
    if (mode !== 'UNKNOWN' && (!pendingContents || !pendingContents.reconciliation_allowed || !currentDisplays().length)) return;
    remainingMode = mode;
    identifyRemaining = mode !== 'UNKNOWN';
    remainingDisplayIds = identifyRemaining ? new Set(currentDisplays().map(row => Number(row.display_id))) : null;
    remainingSearch = '';
    renderContentsDecision();
    renderRecordReadiness();
  }

  function renderContentsDecision() {
    unloadGroups.innerHTML = '';
    if (!pendingIdentity || pendingIdentity.asset_type !== 'CONTAINER') return;
    const tracked = document.createElement('p');
    tracked.className = 'muted';
    tracked.textContent = pendingContents
      ? 'Last recorded contents: ' + currentDisplays().length + ' Displays. Physical contents are unconfirmed until checked.'
      : 'Contents context unavailable. Physical contents are unconfirmed.';
    if (protectedContainer()) {
      const heading = document.createElement('h3');
      heading.textContent = 'This Display stays with its Container';
      unloadGroups.appendChild(heading);
      const explanation = document.createElement('p');
      explanation.textContent = 'Standalone / single-Display Pallet: record where this physical object stopped. Its Display is not emptied or removed from the Container.';
      unloadGroups.appendChild(explanation);
      if (pendingContents.detached_display_count) {
        const warning = document.createElement('p');
        warning.textContent = 'An earlier record shows its Display detached. This needs a historical contents review; this scan records location only.';
        unloadGroups.appendChild(warning);
      }
      return;
    }
    if (contentsView === 'UNLOAD') {
      const back = document.createElement('button');
      back.type = 'button';
      back.textContent = 'Back to contents question';
      back.addEventListener('click', () => switchContentsView('CONTENTS'));
      unloadGroups.appendChild(back);
      unloadGroups.appendChild(tracked);
      renderUnloadHere();
      return;
    }
    const heading = document.createElement('h3');
    heading.textContent = 'Is this Container empty?';
    unloadGroups.appendChild(heading);
    const choices = document.createElement('div');
    choices.className = 'group-actions';
    [['EMPTY', 'Empty'], ['NOT_EMPTY', 'Not Empty'], ['NOT_SURE', 'Not Sure']].forEach(([value, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-pressed', String(contentsDecision === value));
      button.disabled = value === 'EMPTY' && (!pendingContents || !pendingContents.reconciliation_allowed);
      button.addEventListener('click', () => {
        if (recording || reviewing || button.disabled) return;
        unloadedHereDisplayIds = new Set();
        contentsDecision = value;
        identifyRemaining = false;
        remainingMode = null;
        remainingDisplayIds = null;
        remainingSearch = '';
        renderContentsDecision();
        renderRecordReadiness();
      });
      choices.appendChild(button);
    });
    unloadGroups.appendChild(choices);
    unloadGroups.appendChild(tracked);
    const explanation = document.createElement('p');
    if (!pendingContents) explanation.textContent = 'No cached contents. Not Sure records location and flags review; reconnect before changing Display attachments or returning Empty.';
    else if (pendingContents.queue_conflict) explanation.textContent = 'An earlier offline reconciliation failed. Reconnect and review it before changing contents or returning this Container.';
    else if (contentsDecision === 'EMPTY') explanation.textContent = currentDisplays().length + ' last recorded Displays will stop following this Container. Their removal location is inferred from the prior observation: ' + priorLocationText();
    else if (contentsDecision === 'NOT_SURE' || remainingMode === 'UNKNOWN') explanation.textContent = 'Record location only and flag contents for later review. No Display attachment changes are guessed.';
    else if (remainingMode === 'ALL') explanation.textContent = 'All last recorded Displays confirmed still here. They follow this Container to its new stop; nothing is removed.';
    else explanation.textContent = 'A loaded Container can stop here without any Displays being removed. Taking it off a truck is a Container drop, not Display removal.';
    unloadGroups.appendChild(explanation);
    if (contentsDecision === 'NOT_EMPTY') {
      const remainingChoices = document.createElement('div');
      remainingChoices.className = 'group-actions remaining-choices';
      [['ALL', 'All last recorded Displays are still here'],
        ['SELECT', 'Fewer remain — select Display Names'],
        ['UNKNOWN', 'Cannot identify what remains — flag review']].forEach(([mode, label]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-pressed', String(remainingMode === mode));
        button.disabled = mode !== 'UNKNOWN' && (!pendingContents || !pendingContents.reconciliation_allowed || !currentDisplays().length);
        button.addEventListener('click', () => chooseRemaining(mode));
        remainingChoices.appendChild(button);
      });
      unloadGroups.appendChild(remainingChoices);
      if (remainingMode === 'SELECT') {
        if (!remainingDisplayIds) remainingDisplayIds = new Set(currentDisplays().map(row => Number(row.display_id)));
        const prompt = document.createElement('p');
        prompt.textContent = 'Which Display Names are STILL on this Container? Checked names stay with it. Unchecked names were removed at the prior last-known location: ' + priorLocationText();
        unloadGroups.appendChild(prompt);
        const searchLabel = document.createElement('label');
        searchLabel.className = 'remaining-search';
        searchLabel.textContent = 'Find a Display Name';
        const search = document.createElement('input');
        search.type = 'search';
        search.placeholder = 'Search names — selections stay checked';
        search.value = remainingSearch;
        const list = document.createElement('div');
        search.addEventListener('focus', () => pauseScannerForTyping('searching Display Names'));
        search.addEventListener('input', () => {
          remainingSearch = search.value;
          renderRemainingList(list);
        });
        search.addEventListener('blur', restoreScannerCapture);
        searchLabel.appendChild(search);
        unloadGroups.appendChild(searchLabel);
        unloadGroups.appendChild(list);
        renderRemainingList(list);
      }
    }
    if (pendingContents && pendingContents.reconciliation_allowed && selectableUnloadGroups().length) {
      const here = document.createElement('button');
      here.type = 'button';
      here.textContent = 'Displays were physically removed HERE — select Stage groups';
      here.addEventListener('click', () => switchContentsView('UNLOAD'));
      unloadGroups.appendChild(here);
    }
  }

  async function confirmContainerMovement(payload, returningHome) {
    reviewBody.innerHTML = '';
    el('movement-review-title').textContent = (trainingMode ? 'Review test · ' : 'Review · ') + pendingIdentity.identity;
    el('movement-review-confirm').textContent = trainingMode ? 'Confirm test — no writes' : 'Confirm and record';
    const reconciliation = payload.reconciliation;
    const ids = payload.unloaded_display_ids.length ? payload.unloaded_display_ids
      : reconciliation && reconciliation.identify_remaining ? currentDisplays().map(row => Number(row.display_id))
        .filter(id => !reconciliation.remaining_display_ids.includes(id))
      : reconciliation && reconciliation.decision === 'EMPTY' ? currentDisplays().map(row => Number(row.display_id)) : [];
    const removed = currentDisplays().filter(row => ids.includes(Number(row.display_id)));
    const remaining = currentDisplays().filter(row => !ids.includes(Number(row.display_id)));
    const destination = document.createElement('p');
    destination.className = 'review-location ready';
    destination.textContent = returningHome ? 'Return Empty to ' + pendingContents.home_location_code + ' · no GPS needed'
      : parkStaging() ? payload.destination_location_note : 'Container NOW: ' + currentLocationEvidence().label;
    reviewBody.appendChild(destination);
    if (reconciliation) {
      const confirmation = document.createElement('p');
      confirmation.textContent = reconciliation.decision === 'EMPTY' ? 'Contents confirmation: Empty'
        : reconciliation.decision === 'NOT_SURE' || !reconciliation.identify_remaining
          ? 'Contents confirmation: uncertain — flag for later review'
          : removed.length ? 'Contents confirmation: remaining Display Names selected'
            : 'Contents confirmation: all last recorded Displays still here';
      reviewBody.appendChild(confirmation);
    }
    const basis = document.createElement('p');
    basis.textContent = removed.length ? removed.length + ' physically removed · '
      + (payload.unloaded_display_ids.length ? 'observed HERE: ' + currentLocationEvidence().label : 'inferred PRIOR: ' + priorLocationText())
      : 'Location only — no Display attachment changes.';
    reviewBody.appendChild(basis);
    if (payload.unloaded_display_ids.length) {
      selectableUnloadGroups().filter(group => group.display_ids.every(id => ids.includes(id)))
        .forEach(group => appendNames(reviewBody, group.label, group.displays));
    } else if (removed.length) {
      appendNames(reviewBody, 'Displays physically removed', removed);
    }
    if (!parkStaging()) appendNames(reviewBody, 'Last recorded Displays staying attached', remaining);
    if (reconciliation && (reconciliation.decision === 'NOT_SURE'
        || reconciliation.decision === 'NOT_EMPTY' && !reconciliation.identify_remaining)) {
      const warning = document.createElement('p');
      warning.textContent = 'Contents flagged for later review.';
      reviewBody.appendChild(warning);
    }
    reviewing = true;
    renderRecordReadiness();
    try {
      return await new Promise(resolve => {
        reviewDialog.addEventListener('close', () => resolve(reviewDialog.returnValue === 'record'), {once: true});
        reviewDialog.returnValue = 'cancel';
        reviewDialog.showModal();
      });
    } finally {
      reviewing = false;
      renderRecordReadiness();
    }
  }

  function needsDisplayPlacement() {
    return Boolean(pendingIdentity && pendingIdentity.asset_type === 'DISPLAY'
      && (!pendingStateRow || !Array.isArray(pendingStateRow.placement_stages) || pendingStateRow.container_id)
      && (!pendingStateRow || pendingStateRow.position_mode !== 'DETACHED'));
  }

  function placementStages() {
    return (pendingStateRow && pendingStateRow.placement_stages) || [];
  }

  function confirmPlacementStage(id) {
    const stage = placementStages().find(row => Number(row.stage_id) === Number(id));
    if (!stage) return;
    placementStageId = Number(stage.stage_id);
    // A previously selected Container reference/note is not this Display's placement.
    knownReference.value = '';
    locationNote.value = stage.stage_key + ' · ' + stage.stage_name;
    renderRecordReadiness();
  }

  function renderDisplayPlacement() {
    unloadGroups.innerHTML = '';
    const message = document.createElement('p');
    unloadGroups.appendChild(message);
    if (pendingStateRow && pendingStateRow.can_detach === false) {
      message.textContent = 'This Display is one object with its Standalone / singular Display-Pallet. Scan the Container to record its location.';
      return;
    }
    if (!needsDisplayPlacement()) {
      message.textContent = 'This Display is independent. Recording its current location moves only this Display.';
      return;
    }
    message.textContent = 'Is this Display at its setup location now? Confirm what you see here, not where it is going.';
    const choices = document.createElement('div');
    choices.className = 'group-actions';
    [['YES', 'Yes'], ['NO', 'No'], ['NOT_SURE', 'Not Sure']].forEach(([value, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-pressed', String(displayPlacement === value));
      button.addEventListener('click', () => {
        displayPlacement = value;
        placementStageId = null;
        renderDisplayPlacement();
        renderRecordReadiness();
      });
      choices.appendChild(button);
    });
    unloadGroups.appendChild(choices);
    const explanation = document.createElement('p');
    explanation.textContent = displayPlacement === 'YES'
      ? 'Confirm the actual Stage below or choose its nearest GPS Stage above. Only this Display will stop following its Container; other Displays stay attached.'
      : 'No / Not Sure leaves this Display attached and records nothing. Scan the Container to record its location.';
    unloadGroups.appendChild(explanation);
    if (displayPlacement !== 'YES') return;
    const stages = placementStages();
    if (!stages.length) {
      explanation.textContent = 'Stage context unavailable. Reconnect and rescan before detaching this Display.';
      return;
    }
    const label = document.createElement('label');
    label.className = 'placement-stage';
    label.textContent = 'Actual Stage now (confirm even when assigned)';
    const select = document.createElement('select');
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Confirm actual Stage…';
    select.appendChild(placeholder);
    stages.forEach(stage => {
      const option = document.createElement('option');
      option.value = stage.stage_id;
      option.textContent = stage.stage_key + ' · ' + stage.stage_name + (stage.assigned ? ' (assigned)' : '');
      select.appendChild(option);
    });
    select.value = placementStageId || '';
    select.addEventListener('change', () => {placementStageId = null; confirmPlacementStage(select.value); renderRecordReadiness();});
    label.appendChild(select);
    unloadGroups.appendChild(label);
    const candidates = document.createElement('div');
    candidates.className = 'group-actions';
    const ranked = rankedReferences(currentGpsSnapshot());
    const suggestions = [...stages.filter(stage => stage.assigned), ...ranked.map(point =>
      stages.find(stage => String(stage.stage_key) === point.name.split('-')[0])).filter(Boolean).slice(0, 3)];
    const seen = new Set();
    suggestions.forEach(stage => {
      if (seen.has(stage.stage_id)) return;
      seen.add(stage.stage_id);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Confirm ' + stage.stage_key + ' · ' + stage.stage_name + (stage.assigned ? ' (assigned)' : ' (near GPS)');
      button.addEventListener('click', () => {confirmPlacementStage(stage.stage_id); select.value = stage.stage_id;});
      candidates.appendChild(button);
    });
    unloadGroups.appendChild(candidates);
  }

  function renderPending() {
    if (!pendingIdentity) return;
    pendingPanel.hidden = false;
    const label = (pendingContents && pendingContents.label)
      || (pendingStateRow && pendingStateRow.label)
      || pendingIdentity.identity;
    pendingTitle.textContent = pendingIdentity.identity + ' — ' + label;
    const status = (pendingContents && pendingContents.movement_status)
      || (pendingStateRow && pendingStateRow.movement_status)
      || 'No prior movement state';
    pendingState.textContent = 'Current Setup state: ' + String(status).replaceAll('_', ' ');

    if (parkStaging()) {
      pendingState.textContent = 'Park Staging · ' + seasonYear() + ' · Container or Kit location only';
      unloadGroups.innerHTML = '';
      returnHome.hidden = true;
      homeLocationReview.hidden = true;
      renderRecordReadiness();
      return;
    }
    if (pendingIdentity.asset_type === 'CONTAINER') {
      const home = String(
        (pendingContents && pendingContents.home_location_code)
        || (pendingStateRow && pendingStateRow.home_location_code)
        || ''
      ).trim();

      returnHome.hidden = false;
      if (home) {
        returnHome.disabled = false;
        returnHome.textContent = (trainingMode ? 'Test Return Empty ' : 'Return Empty ')
          + pendingIdentity.identity + ' to ' + home;
        if (homeLocationReview) {
          homeLocationReview.hidden = false;
          homeLocationReview.innerHTML = '<strong>Home Location:</strong> ' + escapeHtml(home);
        }
      } else {
        returnHome.disabled = true;
        returnHome.textContent = 'Home Location missing — Manager correction required';
        if (homeLocationReview) {
          homeLocationReview.hidden = false;
          homeLocationReview.innerHTML = '<strong>Home Location missing.</strong> Manager correction required before return.';
        }
      }
    } else {
      returnHome.hidden = true;
    }

    renderRecordReadiness();

    if (pendingIdentity.asset_type !== 'CONTAINER') {
      renderDisplayPlacement();
      return;
    }
    renderContentsDecision();
    renderRecordReadiness();
  }

  const tool = el('container-tool');
  const modeNames = {normal:'Setup', park:'Takedown', pack:'Pack', load:'Trailer Loading', receive:'Workshop Receiving', inquiry:'Inquiry'};
  const isTool = () => ['pack','inquiry','load','receive'].includes(movementMode.value);
  const canPack = () => access && (access.can_manage_setup || access.role_name === 'Production Crew'
    || access.policy_names?.includes('Production Crew'));
  function modeAllowed(mode = movementMode.value) {
    if (!seasonYear()) return false;
    if (mode === 'inquiry') return Boolean(access?.can_read_setup || access?.can_move_setup_assets);
    if (['load','receive'].includes(mode)) return access?.can_move_setup_assets && !trainingMode;
    if (mode === 'pack') return canPack() && !trainingMode;
    return Boolean(access?.can_move_setup_assets);
  }

  // Lookup and Pack share label capture only. Neither calls the movement writer or queue.
  async function containerTool(identity, captureMethod) {
    const loading = movementMode.value === 'load';
    const receiving = movementMode.value === 'receive';
    const inquiry = movementMode.value === 'inquiry';
    if (identity.asset_type !== 'CONTAINER') return setFeedback('blocked','Scan a Container or Kit first.');
    if (!navigator.onLine && !inquiry) return setFeedback('blocked','Reconnect to read current assignments.');
    if (!inquiry && !['HID_SCAN','CAMERA_SCAN'].includes(captureMethod)) {
      return setFeedback('blocked',(loading || receiving) ? 'Scan the physical Container or Kit.' : 'Pack requires a Container scan. Use Inquiry for manual lookup.');
    }
    const id = identity.asset_id, year = seasonYear(), esc = escapeHtml;
    const code = n => 'C' + String(n).padStart(3,'0');
    const get = q => tool.querySelector(q);
    const fields = get('[data-fields]'), error = get('p[role=alert]'), close = get('[data-close]');
    const title = get('h2');
    const session = {busy:false,captureMethod};
    // A paused Pack can carry its real label to a new location review only.
    // Closing a dialog never submits a movement or a trailer command.
    if (movementMode.value === 'pack' && scannerActive && modeAllowed('park')) {
      session.moveToStage = () => {
        if (!current() || session.busy || !scannerActive || !modeAllowed('park')) return;
        session.moveRequested = true;
        tool.close();
      };
    }
    setFeedback("ready", "Checking " + code(id) + "…");
    reviewing = true;
    renderScannerLayoutState();
    fields.onclick = fields.onkeydown = null;
    fields.textContent = 'Loading…';
    title.textContent = modeNames[movementMode.value] + ' · ' + code(id);
    error.textContent = '';
    close.textContent = inquiry ? 'Close' : 'Cancel';
    close.disabled = false;
    close.onclick = () => { if (!session.busy) tool.close(); };
    tool.oncancel = e => { if (session.busy) e.preventDefault(); };
    const generation = ++selectionGeneration;
    const current = () => tool.open && generation === selectionGeneration;
    tool.onclose = () => {
      session.stopVideo?.();
      reviewing = false;
      manualInput.value = '';
      renderScannerLayoutState();
      restoreScannerCapture();
      if (session.moveRequested && generation === selectionGeneration && scannerActive) {
        void continueWithLabel('park',identity,captureMethod);
        return;
      }
      // Show "scan next" only once the dialog has released keyboard capture.
      if (session.message && (loading || receiving)) el('workshop-home').hidden = false;
      setFeedback('ready', session.message || modeNames[movementMode.value] + ' · scan a Container or Kit');
    };
    tool.showModal();
    try {
      if (receiving || loading) {
        const endpoint = '../api/setup/movements/' + (loading ? 'trailer/' : 'workshop/') + id;
        const {unit, manager} = await apiJson(endpoint + '?season_year=' + year);
        if (!current()) return;
        if (unit.container_id !== id) throw new Error('Container identity mismatch. Scan again.');
        title.textContent += ' · ' + unit.description;
        // The physical scan records arrival. Keep the destination visible for the handler.
        const showHome = (saved, duplicate) => {
          const output = el('workshop-home');
          if (loading) {
            const label = (duplicate ? 'Already loaded' : 'Loaded on return trailer') + (saved.unverified_load ? ' · Inventory review required' : '');
            output.innerHTML = '<div>' + esc(code(id)) + ' · ' + esc(saved.description) +
              '</div><strong>' + label + '</strong><div>Scan next</div>';
            session.message = code(id) + ' · ' + label + ' · scan next';
            tool.close();
            return;
          }
          const status = duplicate ? 'Already received' : 'Received at Workshop';
          const storage = saved.receipt_storage;
          const observation = storage ? '<div>Actual storage · ' + esc(storage) + '</div>' +
            '<div>' + (storage === saved.home ? 'Home confirmed' : 'Different from Home · review master assignment') +
            ' · Packing not verified</div>' : '';
          output.innerHTML = '<div>' + esc(code(id)) + ' · ' + esc(saved.description) + '</div>' +
            '<strong>' + (saved.home ? 'Home · ' + esc(saved.home) : 'Home missing · ask Manager') +
            '</strong>' + observation + (saved.unverified_load ? '<div>Inventory review required · Packing not verified</div>' : '') + '<div>' + status + ' · scan next</div>';
          session.message = code(id) + ' · ' + status + ' · scan next';
          tool.close();
        };
        // Container Type 8 is already the trailer, not a unit being loaded
        // onto the general return trailer. Keep packing and transfer separate.
        const dedicated = loading && Boolean(unit.dedicated_trailer);
        const showTrailerPacked = saved => {
          const output = el('workshop-home');
          const status = saved.ready ? 'Trailer ready for return' : 'Trailer packing verified · Captain release pending';
          output.innerHTML = '<div>' + esc(code(id)) + ' · ' + esc(saved.description) +
            '</div><strong>' + status + '</strong><div>Scan next</div>';
          session.message = code(id) + ' · ' + status + ' · scan next';
          tool.close();
        };
        if (loading) {
          if (unit.received) throw new Error('Already received at Workshop. Check the unit.');
          if (dedicated) {
            title.textContent = 'Pack trailer · ' + code(id) + ' · ' + unit.description;
            if (unit.ready || (unit.state==='CHECKED' && unit.accurate)) return showTrailerPacked(unit);
          } else if (unit.trailer_loaded) return showHome(unit, true);
        } else if (unit.received) return showHome(unit, true);
        fields.textContent = loading ? 'Recording trailer load…' : 'Recording Workshop arrival…';
        const eventId = uuid();
        const receive = async (exception, verified_display_ids, observed_storage, unverified_load) => {
          if (session.busy || !current()) return;
          session.busy = close.disabled = true;
          try {
            if (!navigator.onLine || trainingMode || !modeAllowed()) throw new Error('Live receiving unavailable.');
            const result = await apiJson(endpoint, {
              method:'POST', headers:{'Content-Type':'application/json','X-MSB-Setup-Command':'1'},
              body:JSON.stringify({season_year:year, client_event_id:eventId, capture_method:captureMethod,
                device_id:deviceId(), revision:unit.revision, home:unit.home, exception, verified_display_ids, observed_storage, unverified_load})
            });
            if (!result.unit?.[loading ? 'trailer_loaded' : 'received'] || result.unit.container_id !== id) throw new Error('Transfer unconfirmed. Rescan.');
            showHome(result.unit, false);
          } catch (err) {
            fields.textContent = 'Transfer unconfirmed. Close and rescan to check.';
            error.textContent = err.message;
          } finally {
            session.busy = close.disabled = false;
          }
        };
        if ((unit.ready || (!loading && unit.unverified_load && unit.trailer_loaded)) && !dedicated) return await receive('');
        if (unit.single_label_load && !dedicated) {
          // The Container label is also the label of this integral Display.
          // Verify the one active Display at the actual load or receipt;
          // a Workshop receipt does not imply an earlier trailer load.
          return await receive('');
        }
        const captainNotice = () => {
          const captains = unit.packing_captains || [];
          return captains.length ? '<p><strong>Assigned Captain' + (captains.length>1?'s':'') + '</strong></p>' +
            captains.map(c=>'<div>'+esc(c.name||'Captain not assigned')+
              (c.stage?' · '+esc(c.stage):'')+'</div>').join('') :
            '<p>No scheduled packing Captain found.</p>';
        };
        // A usable manifest must still be verified in the park. The only
        // exception is an explicit physical observation when inventory cannot
        // be checked (missing labels, no manifest, or unmanageable inventory).
        const addInventoryException = () => {
          if (dedicated || unit.inventory_exception_allowed!==true) return;
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.unusableInventory = '';
          button.textContent = unit.bulk_items?.length ? 'Load unverified · inventory review' : 'Inventory cannot be verified';
          button.onclick = () => {
            if (session.busy) return;
            session.stopVideo?.();
            fields.innerHTML = '<p>' + (unit.bulk_items?.length ?
              'Use when the Captain cannot finish the bulk count or release before transport.' :
              'Use only when labels or inventory are missing or unusable. If the normal manifest can be checked, pause and verify it at the park.') + '</p>' +
              captainNotice() + '<p>Confirm only if this container is physically loaded on the return trailer. ' +
              'The assigned Captain owns the count. Packing remains unverified and requires inventory review.</p>' +
              '<button type="button" class="primary" data-confirm-unverified>Confirm physical load · inventory review</button>';
            close.textContent = 'Cancel / rescan';
            get('[data-confirm-unverified]').onclick = () => void receive('', undefined, undefined, true);
          };
          fields.append(button);
        };
        if (loading && unit.integral_display_id && !dedicated) {
          fields.textContent = 'This Container is the Display. Packing conflict or issue must be resolved before loading.';
          return;
        }
        if (loading) {
          if (!dedicated && unit.bulk_items?.length) {
            fields.innerHTML = '<p>Assigned Captain normally counts the unlabelled contents in Check Packing and releases this container. If that cannot be completed now, set aside or record the physical load for inventory review.</p>' +
              (unit.bulk_count_evidence ? '<p>Captain count recorded. Packing release pending.</p>' : '<p>Captain count pending.</p>') + captainNotice();
            if (unit.inventory_exception_allowed) addInventoryException();
            close.textContent = 'Pause / Set Aside';
            return;
          }
          fields.innerHTML = dedicated ? '<p>Check material placed on this trailer. No return-trailer movement is recorded.</p>' : packingNotice(unit.packing) + 'Hold for packing release. ' + captainNotice();
          if (!unit.can_verify || !unit.expected?.length) {
            fields.append(dedicated&&!unit.expected?.length?'No active Display inventory recorded for this trailer. Review the existing inventory before confirming packing.':'Set aside for packing review. Check the manifest, kit status or open issues.');
            addInventoryException();
            return;
          }
          close.textContent = 'Pause / Set Aside';
          fields.innerHTML += '<p>Resume saved checks or set aside for Pack. Scan any missing displays.</p>' +
            '<button type="button" class="primary" data-verify>Verify now</button>';
          addInventoryException();
          const startVerification = () => {
            // Reuse the physical container scan. Save each observation separately from the load.
            const expected = new Map(unit.expected.map(d => [d.id,d.name]));
            const seen = new Set(), wrong = new Set();
            const grouped = dedicated && Boolean(unit.pack_groups?.length);
            fields.innerHTML = '<label>'+(grouped?'Scan individual Display when needed':'Scan each display · no need to tap the field') +
              '<input data-display-scan autocomplete="off" inputmode="none" autocapitalize="off"></label>' +
              '<strong data-count></strong><div data-wrong></div><div data-trailer-groups></div>' +
              '<div class="td-manifest"></div><button type="button" data-load-verified class="primary" disabled>' +
              (dedicated?'Finish trailer packing':'Verify and load')+'</button>';
            const input = get('[data-display-scan]'), finish = get('[data-load-verified]');
            const queue = [];
            let saving = false;
            function paint() {
              seen.clear();
              wrong.clear();
              for (const n of unit.seen) {
                if (!expected.has(n)) wrong.add(n);
                else if (!unit.holds.some(h=>h.id===n)) seen.add(n);
              }
              get('[data-count]').textContent = seen.size + ' of ' + expected.size + (grouped?' Displays confirmed packed':' displays scanned');
              const groups = grouped ? unit.pack_groups : [];
              const groupIds = new Set(groups.flatMap(g=>g.display_ids));
              // Reuse the Pack Stage-group controls; all listed group members
              // are accessible on expansion. Keep ambiguous/loose pieces separate.
              get('[data-trailer-groups]').innerHTML = grouped ? packingGroupControls(unit,n=>seen.has(n),esc,!saving&&!wrong.size,
                'Resolve wrong Display scans before confirming a group.') : '';
              const individual = [...expected].filter(([n])=>!groupIds.has(n));
              get('.td-manifest').innerHTML = (grouped&&individual.length?'<strong>Individual verification required</strong>':'') + individual.map(([n,name]) =>
                '<div>' + (seen.has(n) ? '✓' : 'Missing') + ' · DISP:' + n + ' · ' + esc(name) + '</div>').join('');
              get('[data-wrong]').innerHTML = placementWarnings(unit,code) + [...wrong].map(n =>
                '<p>Wrong display · DISP:' + n + ' <button type="button" data-removed="'+n+'">Physically removed</button></p>').join('');
              finish.disabled = saving || !unit.accurate || wrong.size > 0 || seen.size !== expected.size;
              input.focus();
            }
            // Preserve scanner order. Only the server can confirm a check mark.
            async function save(action,n,groups) {
              if (!current() || input.disabled || (session.busy && !saving)) return;
              queue.push(action==='GROUP_CONFIRM'?{action,groups}:{action,display_id:n});
              if (saving) return;
              saving = session.busy = close.disabled = finish.disabled = true;
              error.textContent = 'Saving…';
              try {
                while (queue.length) {
                  const entry = queue.shift();
                  const duplicate = seen.has(entry.display_id);
                  const corrected = entry.action==='SCAN' && unit.holds.some(h=>h.id===entry.display_id && h.container);
                  const {unit:saved} = await apiJson(endpoint+'/scan',{
                    method:'POST',headers:{'Content-Type':'application/json','X-MSB-Setup-Command':'1'},
                    body:JSON.stringify({...entry,season_year:year,revision:unit.revision,capture_method:captureMethod})
                  });
                  if (!current()) return;
                  if (saved.container_id!==id || saved.revision!==unit.revision+(entry.groups?.length||1) ||
                      JSON.stringify(saved.expected)!==JSON.stringify(unit.expected))
                    throw new Error('Packing changed.');
                  Object.assign(unit,saved);
                  paint();
                  error.textContent = queue.length ? 'Saving…' : entry.action==='GROUP_CONFIRM'?'Saved · selected groups confirmed on this trailer':corrected ? 'Saved · DISP:'+entry.display_id+' checked here. Earlier placement cleared.' : duplicate ? 'Duplicate scan · counted once' : 'Saved';
                }
                saving = false;
                paint();
              } catch (err) {
                queue.length = 0;
                input.disabled = finish.disabled = true;
                session.stopVideo?.();
                error.textContent = err.message + ' Scans unconfirmed. Close and rescan container to check.';
              } finally {
                saving = session.busy = close.disabled = false;
              }
            }
            function accept(raw) {
              const item = parseIdentity(raw);
              if (item?.asset_type !== 'DISPLAY') {
                error.textContent = 'Scan a display label for ' + code(id) + '.';
                return;
              }
              void save('SCAN',item.asset_id);
            }
            captureDialogLabel(tool,'[data-display-scan]',accept);
            fields.onclick = e => {
              if (session.busy) return;
              if (e.target.closest('[data-select-groups]')) {
                fields.querySelectorAll('[data-group-stage]').forEach(box=>{box.checked=true;});
                return;
              }
              if (e.target.closest('[data-confirm-groups]')) {
                const stages=new Set([...fields.querySelectorAll('[data-group-stage]:checked')].map(box=>Number(box.dataset.groupStage)));
                const groups=(unit.pack_groups||[]).filter(g=>stages.has(g.stage_id)).map(({stage_id,display_ids})=>({stage_id,display_ids}));
                if(!groups.length){error.textContent='Select the physically loaded Stage groups first.';return;}
                void save('GROUP_CONFIRM',null,groups);return;
              }
              if(e.target.dataset.removed)void save('REMOVE',Number(e.target.dataset.removed));
            };
            if (captureMethod === 'CAMERA_SCAN') {
              const video = document.createElement('video');
              video.muted = video.playsInline = true;
              video.style.width = '100%';
              input.parentElement.after(video);
              let stream;
              session.stopVideo = () => stream?.getTracks().forEach(t=>t.stop());
              const capture = async () => {
                try {
                  stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});
                  if (!current() || input.disabled || !video.isConnected) return session.stopVideo();
                  video.srcObject = stream;
                  await video.play();
                  let previous = '';
                  while (current() && video.isConnected && !input.disabled) {
                    const [result] = await barcodeDetector.detect(video);
                    const raw = result?.rawValue || '';
                    if (raw && raw !== previous) accept(raw);
                    previous = raw;
                    await new Promise(resolve=>setTimeout(resolve,150));
                  }
                } catch (err) {
                  if (current()) error.textContent = 'Camera unavailable. Use the scanner or cancel.';
                } finally { session.stopVideo(); }
              };
              void capture();
            }
            finish.onclick = () => {
              if (!unit.accurate || wrong.size || seen.size !== expected.size || session.busy) return;
              if (input.value.trim()) {
                error.textContent = 'Finish the pending scan first.';
                input.focus();
                return;
              }
              finish.disabled = input.disabled = true;
              session.stopVideo?.();
              if(!dedicated){void receive('', [...seen]);return;}
              // End the physical trailer packing check, not a transfer.
              session.busy=close.disabled=true;
              void (async()=>{
                try {
                  const {unit:saved}=await apiJson(endpoint+'/scan',{
                    method:'POST',headers:{'Content-Type':'application/json','X-MSB-Setup-Command':'1'},
                    body:JSON.stringify({action:'FINISH_TRAILER_PACK',season_year:year,revision:unit.revision,capture_method:captureMethod})
                  });
                  if(!current())return;
                  if(saved.container_id!==id || saved.state!=='CHECKED' || !saved.accurate || saved.revision!==unit.revision+1)
                    throw new Error('Trailer check unconfirmed. Rescan.');
                  showTrailerPacked(saved);
                }catch(err){error.textContent=err.message+' Close and rescan trailer to check.';}
                finally{session.busy=close.disabled=false;}
              })();
            };
            addInventoryException();
            paint();
          };
          if(dedicated)startVerification();
          else {get('[data-verify]').onclick=startVerification; addInventoryException();}
          return;
        }
        // Physical reconciliation when earlier Takedown scans never occurred.
        // Require a deliberate storage observation using existing active codes.
        if (unit.receipt_without_release) {
          const missed = 'Packing release not recorded; physical receipt confirmed';
          const locations = Array.isArray(unit.storage_locations) ? unit.storage_locations : [];
          // Storage codes have the canonical R<row><column>-<shelf>-<slot>
          // or Z-<zone> format. Group by actual rack without guessing a slot.
          const rackFor = loc => loc.startsWith('Z-') ? 'Z' : loc.split('-')[0];
          const racks = [...new Set(locations.map(rackFor))];
          fields.innerHTML = '<p>Earlier packing release not recorded. Confirm where this unit actually is. ' +
            'Contents will remain unverified.</p><strong>Assigned Home · ' + esc(unit.home || 'Not assigned') +
            '</strong><p>If already in storage, select the actual rack or storage location.</p>' +
            '<label>Rack / zone <select data-storage-rack><option value="">Select rack or zone…</option>' +
            racks.map(rack => '<option value="' + esc(rack) + '">' + esc(rack === 'Z' ? 'Zones / non-rack locations' : rack) + '</option>').join('') +
            '</select></label><label>Actual shelf / slot or zone <select data-actual-storage><option value="">Select location…</option></select></label>' +
            (locations.includes(unit.home) ? '<button type="button" data-at-home>Confirm physically at Home · ' + esc(unit.home) + '</button>' : '') +
            '<button type="button" class="primary" data-store disabled>Record actual storage location</button>' +
            '<button type="button" data-arrival>At Workshop, not yet put away</button>';
          const atHome = get('[data-at-home]');
          if (atHome) atHome.onclick = () => void receive(missed, undefined, unit.home);
          const rackSelect = get('[data-storage-rack]');
          const storageSelect = get('[data-actual-storage]');
          const fillSlots = () => {
            storageSelect.innerHTML = '<option value="">Select location…</option>' +
              locations.filter(loc => rackFor(loc) === rackSelect.value)
                .map(loc => '<option value="' + esc(loc) + '">' + esc(loc) + '</option>').join('');
            storageSelect.disabled = !rackSelect.value;
            get('[data-store]').disabled = true;
          };
          rackSelect.onchange = fillSlots;
          const homeRack = unit.home ? rackFor(unit.home) : '';
          if (racks.includes(homeRack)) rackSelect.value = homeRack;
          fillSlots();
          storageSelect.onchange = () => { get('[data-store]').disabled = !locations.includes(storageSelect.value); };
          get('[data-store]').onclick = () => {
            const actual = storageSelect.value;
            if (!locations.includes(actual)) { error.textContent = 'Select the actual storage location.'; return; }
            void receive(missed, undefined, actual);
          };
          get('[data-arrival]').onclick = () => void receive(missed);
          return;
        }
        // Only exceptions require a decision. Never fabricate a packing release.
        fields.innerHTML = packingNotice(unit.packing) + '<p>Missing or unresolved packing release. Manager review required.</p>';
        if (!manager) return;
        fields.innerHTML += '<label>Exception reason <input data-exception maxlength="250"></label>' +
          '<button type="button" class="primary" data-receive>Receive with exception</button>';
        get('[data-receive]').onclick = () => {
          const reason = get('[data-exception]').value.trim();
          if (reason.length < 5) {
            error.textContent = 'Enter a reason for this exception (5–250 characters).';
            return;
          }
          void receive(reason);
        };
        return;
      }
      if (inquiry) {
        let snapshot=readDownloadedInquiry(), cachedUnit, unit, state, live=true;
        if (navigator.onLine) {
          // Current Inquiry remains authoritative online; a failed API read
          // can fall back to downloaded reference, never to a guessed location.
          try {
            const parts=await Promise.all([
              boundedInquiryJson('../api/setup/movements/expected/'+id),
              boundedInquiryJson('../api/setup/movements/state?season_year='+year+'&asset_type=CONTAINER&asset_id='+id)
            ]);
            unit=parts[0].unit;state=parts[1].state;
            if(!unit||Number(unit.container_id)!==id)throw new Error('Container not verified by live server.');
          }catch(err){
            if(err.httpStatus && err.httpStatus<500) {
              if([401,403].includes(err.httpStatus))discardInquiry();
              throw err;
            }
            live=false;
            if(navigator.onLine)networkState.textContent='SERVER UNREACHABLE · downloaded reference only';
          }
        }else live=false;
        if (!snapshot && navigator.onLine) snapshot=await refreshInquiry();
        snapshot=readDownloadedInquiry();
        cachedUnit=snapshot?.items.find(u=>Number(u.container_id)===id);
        if (!current())return;
        if (!live) {
          if (!cachedUnit) throw new Error('Container not in downloaded staging reference. Reconnect and refresh; no current assignment verified.');
          unit=cachedUnit;
          state={home_location_code:unit.home,current_location_note:unit.current_location_note,stage_name:unit.current_stage,last_movement_at:unit.last_movement_at};
        }
        title.textContent += ' · ' + unit.description;
        const gps=state?.gps_latitude!=null&&state?.gps_longitude!=null
          ? 'GPS '+state.gps_latitude+', '+state.gps_longitude:'';
        const last=state?.current_location_note?.trim()||state?.stage_name?.trim()||gps;
        const history=!state?'Location unavailable':last?'Last recorded · '+last:
          state.last_movement_at?'Previous scan recorded — location unknown':'No location recorded';
        fields.innerHTML=(live?'':'<p><strong>OFFLINE · downloaded reference only; current location not confirmed.</strong></p>')+
          stagingReferenceHtml(cachedUnit,snapshot)+packingNotice(state?.packing)+
          '<h3>Assigned Home · '+esc(state?.home_location_code||'Unknown')+'</h3><p>'+esc(history)+
          (state?.last_movement_at?' · '+esc(new Date(state.last_movement_at).toLocaleString()):'')+
          '</p><p>Expected contents · read only</p><ul>'+
          unit.expected.map(d=>{
            const linked=cachedUnit?.expected.find(x=>x.id===d.id)?.stages||[];
            return '<li>Display '+d.id+' · '+esc(d.name)+(linked.length?' · '+esc(linked.map(a=>a.stage_name).join(' / ')):'')+'</li>';
          }).join('')+'</ul>';
        if (unit.kit && live) {
          try {
            const result=await apiJson('../api/setup/containers/'+id+'/extra-materials');
            if(!current())return;
            fields.innerHTML+='<h3>Kit inventory</h3>'+(result.contents?.length
              ? '<ul>'+result.contents.map(m=>'<li>'+esc(m.material_name)+' · '+esc(m.expected_quantity??'Quantity unverified')+' '+esc(m.quantity_uom)+'</li>').join('')+'</ul>'
              : '<p>No kit items listed.</p>');
          }catch(err){if(current())fields.innerHTML+='<p>Live kit inventory unavailable.</p>';}
        }else if(unit.kit)fields.innerHTML+='<p>Kit item detail requires connection.</p>';
        else if(!unit.expected.length)fields.innerHTML+='<p>No active Displays assigned.</p>';
        return;
      }
      let board;
      async function load() {
        board = (await apiJson('../api/setup/scheduling-board/takedown?season_year=' + year)).board;
        if (Number(board.session?.season_year) !== year || ['COMPLETE','HISTORICAL_VERIFICATION'].includes(board.session.session_status))
          throw new Error('An open Takedown season is required.');
      }
      await load();
      if (!current()) return;
      const linked = board.tasks.filter(t => t.units?.some(u => u.container_id === id));
      const tasks = linked.filter(t => t.scheduled);
      const packUnit = linked[0]?.units.find(u => u.container_id === id);
      // Read the same saved evidence before asking which Stage is being packed.
      const progress = packUnit && !packUnit.kit && !packUnit.ready && !packUnit.trailer_loaded
        ? packingStops(packUnit,null,tasks,d => packUnit.seen.includes(d) &&
            !(packUnit.holds||[]).some(h => h.id===d),esc,code) : null;
      if (!tasks.length) {
        // GAL 2027-01-01 #512: Add & Pick is not a work assignment.
        // A physically scanned Container may still be packed against its
        // canonical master manifest. Do not fabricate a scheduled task.
        const endpoint='../api/setup/movements/physical-pack/'+id;
        const loadPhysical=async()=>{
          const data=await apiJson(endpoint+'?season_year='+year);
          if(data.unit?.container_id!==id||data.unit.scheduled)throw new Error('Packing assignment changed. Close and rescan.');
          if(data.unit.dedicated_trailer)throw new Error('Use Trailer Loading to pack this dedicated trailer.');
          session.context={units:[data.unit]};
          session.physicalStages=data.stages||[];
        };
        await loadPhysical();
        if(!current())return;
        const savePhysical=async(_year,_context,action,data)=>{
          if(!current()||!navigator.onLine||trainingMode||!canPack())throw new Error('Live packing unavailable.');
          const payload={season_year:year,action,check_revision:data.check_revision,
            display_id:data.display_id??null,notes:data.notes??null,container_capture_method:captureMethod};
          if(action==='CAPTAIN_COUNT')Object.assign(payload,{count_mode:data.count_mode,counts:data.counts});
          const result=await apiJson(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-MSB-Setup-Command':'1'},
            body:JSON.stringify(payload)});
          if(!result.saved||result.unit?.container_id!==id)throw new Error('Physical packing save not confirmed.');
        };
        title.textContent='Physical Container packing · '+code(id);
        openPackingScanner(null,id,Object.assign(session,{
          physicalPack:true,dialog:tool,fields,error,get,
          getBoard:()=>({tasks:[],stages:session.physicalStages}),
          manager:access.can_manage_setup,access,canWrite:true,esc,code,
          unitText:u=>u.workshop_received?'Received at Workshop':u.trailer_loaded?'On return trailer':u.ready?'Ready for pickup':u.issue?'Exception':u.state,
          current,year,tdFieldSave:savePhysical,load:loadPhysical,render:()=>{},containerScanned:true
        }));
        return;
      }
      async function save(season,task,action,data) {
        if (!current() || !navigator.onLine || trainingMode || !canPack()) throw new Error('Live packing unavailable.');
        const result = await apiJson('../api/setup/scheduling-board/takedown/field',{
          method:'POST',headers:{'Content-Type':'application/json','X-MSB-Setup-Command':'1'},
          body:JSON.stringify({...data,action,operation:'TAKEDOWN',season_year:season,
            task_id:task.task_id,plan_revision:task.plan_revision})
        });
        if (!result.saved) throw new Error('Save not confirmed.');
      }
      const label = t => t.stage_name + ' · ' + t.task_snapshot.task_name + ' · ' + t.work_date + ' ' + t.shift;
      function begin(t) {
        title.textContent = label(t);
        openPackingScanner(t.task_id,id,Object.assign(session,{
          dialog:tool,fields,error,get,getBoard:()=>board,manager:access.can_manage_setup,access,canWrite:true,
          esc,code,unitText:u=>u.workshop_received?'Received at Workshop':u.trailer_loaded?'On return trailer':u.ready?'Ready for pickup':u.issue?'Exception':u.state,
          current,year,tdFieldSave:save,load,render:()=>{},containerScanned:true
        }));
      }
      if (tasks.length === 1) begin(tasks[0]);
      else {
        fields.innerHTML = (progress?.html || '') + '<p>Choose the assignment you are packing.</p>';
        const review = document.createElement('details');
        review.innerHTML = '<summary style="padding:16px">Review completed stops</summary>';
        for (const task of tasks) {
          const group = progress?.groups.get(task.stage_id);
          const done = group && group.done===group.total;
          const button = document.createElement('button');
          button.style.minHeight = '56px';
          button.textContent = (done?'Packed · ':group?(group.total-group.done)+' left · ':'') + label(task);
          button.onclick = () => begin(task);
          // Leave final check and exception review accessible when all are scanned.
          (done && progress.remaining ? review : fields).appendChild(button);
        }
        if (review.childElementCount>1) fields.appendChild(review);
      }
    } catch (err) {
      if (current()) {
        if (fields.textContent === 'Loading…') fields.textContent = '';
        error.textContent = err.message;
      }
    }
  }

  // Only the most recent confirmed physical staging scan may be reused.
  // Another label, Stop Scanner or a mode change expires the shortcut.
  let stagedLabel = null;
  function clearStageActions() {
    stagedLabel = null;
    if (!pendingIdentity) setParkGuide(null);
    el('park-actions').hidden = true;
  }
  function offerStageActions(identity, method, destination) {
    if (!scannerActive || trainingMode || method !== 'HID_SCAN' || !parkStaging()) return;
    stagedLabel = {identity, method};
    el('park-saved').textContent = identity.identity + ' · ' + destination;
    el('park-pack').hidden = !modeAllowed('pack') || !navigator.onLine;
    el('park-actions').hidden = false;
    el('running-mode').scrollIntoView({block:'center'});
  }
  async function continueWithLabel(mode, identity, method) {
    if (!['park','pack'].includes(mode) || !scannerActive || pendingIdentity || recording ||
        reviewing || trainingMode || !modeAllowed(mode) || scanBuffer || manualInput.value.trim()) return;
    if (mode === 'pack' && !navigator.onLine) return setFeedback('warning','Reconnect before packing.');
    resetAssetEntryForNextScan();
    setMode(mode);
    await selectIdentity(identity,method);
    restoreScannerCapture();
  }
  for (const [button, mode] of [['park-pack','pack'],['park-move','park']]) {
    el(button).onclick = () => {
      if (stagedLabel) void continueWithLabel(mode, stagedLabel.identity, stagedLabel.method);
    };
  }
  el('park-next-unit').onclick = () => {
    clearStageActions();
    restoreScannerCapture();
    setFeedback('ready','Scan the next Container or Kit');
  };

  async function selectIdentity(identity, captureMethod) {

    if (recording || reviewing) return;
    clearStageActions();
    if (!movementMode.value && !await chooseMode()) return;
    if (!modeAllowed()) return setFeedback('blocked','This mode requires authorization. Live packing and receiving are disabled in training.');
    if (isTool()) return containerTool(identity, captureMethod);
    if (parkStaging() && (pendingIdentity || identity.asset_type !== 'CONTAINER')) {
      setFeedback('blocked', pendingIdentity ? 'Record or clear the current Container first.' : 'Park Staging accepts Containers and Kits only.');
      return;
    }
    const generation = ++selectionGeneration;
    contentsDecision = null;
    identifyRemaining = false;
    remainingMode = null;
    unloadedHereDisplayIds = new Set();
    contentsView = 'CONTENTS';
    remainingDisplayIds = null;
    remainingSearch = '';
    displayPlacement = null;
    placementStageId = null;
    clearPackingPanel();
    pendingIdentity = identity;
    if (parkStaging()) setParkGuide(identity);
    pendingCaptureMethod = captureMethod;
    renderScannerLayoutState();
    pendingContents = null;
    pendingStateRow = null;
    setFeedback('ready', identity.identity + ' — loading current movement context…');

    try {
      if (identity.asset_type === 'CONTAINER' && !parkStaging()) {
        const contents = await fetchContainerContents(identity.asset_id);
        if (generation !== selectionGeneration) return;
        pendingContents = contents;
        pendingStateRow = pendingContents;
      } else {
        const state = await fetchState(identity);
        if (generation !== selectionGeneration) return;
        pendingStateRow = state;
      }
    } catch (error) {
      if (generation !== selectionGeneration) return;
      if (navigator.onLine) {
        if ([401,403].includes(error.httpStatus)) discardInquiry();
        clearPending();
        setFeedback('warning', identity.identity + ' — ' + (error.message || error));
        return;
      }
      pendingStateRow = {
        label: identity.identity,
        movement_status: 'OFFLINE — CURRENT CONTEXT UNAVAILABLE'
      };
    }

    renderPending();
    renderRecordReadiness();
    setFeedback('ready', identity.identity + (needsDisplayPlacement()
      ? ' — answer the setup location question, then confirm the actual Stage'
      : identity.asset_type === 'CONTAINER' && !parkStaging() && !protectedContainer()
        ? ' — answer Empty / Not Empty / Not Sure, confirm location, then review'
        : ' — now confirm location evidence, then review and record'));
    if (identity.asset_type === 'CONTAINER' && pendingStateRow?.packing) {
      const live = navigator.onLine;
      packingPanel.innerHTML = live ? packingNotice(pendingStateRow.packing)
        : '<strong>Offline · reconnect to check remaining packing stops.</strong>';
      packingPanel.hidden = false;
      setFeedback('warning',identity.identity + (live ? ' · Not ready for pickup' : ' · Packing status unavailable'));
      // Reuse the real scan only on an explicit mode change. No location or
      // packing release is written by these controls.
      const action = (label,mode) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.style.minHeight = '56px';
        button.textContent = label;
        button.onclick = () => {
          if (recording || reviewing || generation !== selectionGeneration) return;
          if (mode === 'pack' && parkStaging() && (knownReference.value || locationNote.value.trim())) {
            setFeedback('warning','Review and record the new location before resuming Pack.');
            return;
          }
          resetAssetEntryForNextScan();
          if (mode) {
            setMode(mode);
            void selectIdentity(identity,captureMethod);
          }
        };
        packingPanel.append(button);
      };
      if (live && canPack() && !trainingMode && ['HID_SCAN','CAMERA_SCAN'].includes(captureMethod))
        action('Resume Packing','pack');
      if (!parkStaging()) action('Record current location in Takedown','park');
      else packingPanel.insertAdjacentHTML('beforeend','<p>Confirm the actual location below. Saved scans stay with the container.</p>');
      action('Cancel / Scan next',null);
      if (!parkStaging()) packingPanel.scrollIntoView({block:'center'});
    } else if (!parkStaging() && window.matchMedia && window.matchMedia('(max-width: 900px)').matches && locationPanel) {
      locationPanel.scrollIntoView({behavior: 'smooth', block: 'start'});
    }
    showParkControls();
  }

  async function recordPending(returningHome) {
    if (recording || reviewing) return;
    if (!pendingIdentity) {
      setFeedback('blocked', 'Select a Container or Display first.');
      return;
    }

    const identity = pendingIdentity;
    if (parkStaging() && (returningHome || identity.asset_type !== 'CONTAINER')) return;
    if (needsDisplayPlacement() && (displayPlacement !== 'YES' || !placementStageId)) {
      setFeedback('blocked', 'Confirm Yes and the actual Stage before detaching this Display. No / Not Sure records nothing.');
      return;
    }
    if (identity.asset_type === 'DISPLAY' && pendingStateRow && pendingStateRow.can_detach === false) {
      setFeedback('blocked', 'Scan the Container for this Standalone / singular Display-Pallet.');
      return;
    }
    if (identity.asset_type === 'CONTAINER' && !containerDecisionReady()) {
      setFeedback('blocked', 'Answer Empty / Not Empty / Not Sure and confirm the contents before recording.');
      return;
    }
    const action = returningHome
      ? 'RETURNED'
      : ({CONTAINER:'CONTAINER_MOVE',DISPLAY:'DISPLAY_MOVE',CONTROLLER:'CONTROLLER_MOVE'})[identity.asset_type];

    if (!returningHome && !currentGpsSnapshot() && !destinationNote() && !placementStageId) {
      setFeedback('blocked', 'LOCATION NEEDED — start GPS, confirm a named reference, or enter a location note.');
      return;
    }

    const unloaded = identity.asset_type === 'CONTAINER' ? selectedUnloadedDisplayIds() : [];
    if (returningHome && unloaded.length) {
      setFeedback('blocked', 'Record the Displays physically removed here first, then check Empty for Return Empty.');
      return;
    }
    const payload = movementPayload(identity, action, pendingCaptureMethod, unloaded);
    if (needsDisplayPlacement()) {
      const stage = placementStages().find(row => Number(row.stage_id) === placementStageId);
      payload.display_placement = 'YES';
      payload.destination_stage_id = placementStageId;
      payload.destination_location_note = stage.stage_key + ' · ' + stage.stage_name;
      payload.notes = 'display_setup_location_confirmed=true; direct_display_observation=true';
      if (!window.confirm('Confirm ' + pendingStateRow.label + ' is at its setup location NOW:\n'
          + payload.destination_location_note + '\n\nDetach only this Display from its Container and record here?')) return;
    }
    if (parkStaging()) {
      // Repeatable #88 location evidence only. Never infer an unload or final Stage.
      const fix = payload.gps_latitude == null ? '' :
        'GPS ' + payload.gps_latitude.toFixed(6) + ', ' + payload.gps_longitude.toFixed(6);
      if (!payload.destination_location_note && !fix) {
        setFeedback('blocked', 'Wait for GPS or enter a location.');
        return;
      }
      payload.destination_location_note = 'Park staging · ' + [payload.destination_location_note, fix].filter(Boolean).join(' · ');
      payload.notes = ['TAKEDOWN | PARK_STAGING', payload.notes].filter(Boolean).join(' | ');
    } else if (identity.asset_type === 'CONTAINER') {
      if (unloaded.length) {
        payload.notes = [payload.notes, 'direct_container_unload=true'].filter(Boolean).join('; ');
      } else if (protectedContainer() && !returningHome) {
        payload.notes = [payload.notes, 'protected_container_move=true'].filter(Boolean).join('; ');
      } else {
        try {
          payload.reconciliation = reconciliationPayload();
          if (returningHome && payload.reconciliation.decision !== 'EMPTY') throw new Error('Confirm Empty before Return Empty.');
        } catch (error) {
          setFeedback('blocked', error.message);
          return;
        }
      }
    }

    if (identity.asset_type === 'CONTAINER' && !await confirmContainerMovement(payload, returningHome)) return;

    if (trainingMode) {
      const gps = currentGpsSnapshot();
      const evidence = currentLocationEvidence();
      let message = 'TRAINING — WOULD RECORD ' + identity.identity;
      if (returningHome) {
        message += ' RETURNED HOME';
      } else {
        message += ' HERE';
        if (evidence.ready && evidence.label) message += ' · ' + evidence.label;
        if (gps) message += ' · GPS ±' + Math.round(Number(gps.accuracy_m || 0) * 3.280839895) + ' ft';
        if (unloaded.length) message += ' · would leave ' + unloaded.length + ' Display' + (unloaded.length === 1 ? '' : 's') + ' here';
      }
      if (payload.reconciliation && (payload.reconciliation.decision === 'EMPTY' || payload.reconciliation.identify_remaining)) {
        const count = currentDisplays().length - (payload.reconciliation.remaining_display_ids || []).length;
        if (count) message += ' · would reconcile ' + count + ' Displays at prior location';
      }
      if (payload.display_placement) message += ' · would detach only this Display at confirmed Stage';
      if (payload.reconciliation && payload.reconciliation.review_context) message += ' · would flag contents for later review';
      resetAssetEntryForNextScan();
      setFeedback(
        'success',
        message + ' · NOTHING RECORDED'
          + (scannerActive ? ' · SCANNER READY — scan next asset' : '')
      );
      return;
    }

    recording = true;
    renderRecordReadiness();
    setFeedback('ready', identity.identity + ' — recording physical observation…');

    try {
      const result = await sendOrQueue(payload);
      if (result.queued) {
        setFeedback('offline', identity.identity + ' — OBSERVATION QUEUED OFFLINE'
          + (payload.reconciliation && payload.reconciliation.review_context ? ' · CONTENTS REVIEW QUEUED' : ''));
      } else if (returningHome) {
        setFeedback('success', identity.identity + ' — RETURNED HOME '
          + String((result.movement && result.movement.home_location_code) || '')
          + (result.movement && result.movement.unloaded_display_count
            ? ' · ' + result.movement.unloaded_display_count + ' Displays reconciled at prior location' : ''));
      } else {
        const movement = result.movement || {};
        const unloadCount = Number(movement.unloaded_display_count || 0);
        const gps = currentGpsSnapshot();
        let message = identity.identity + ' — LOCATION RECORDED';
        if (parkStaging()) message += ' · ' + payload.destination_location_note;
        if (payload.display_placement) message += ' · ONLY THIS DISPLAY DETACHED';
        if (payload.reconciliation && payload.reconciliation.review_context) message += ' · CONTENTS FLAGGED FOR REVIEW';
        if (unloadCount) message += ' · ' + unloadCount + ' Display' + (unloadCount === 1 ? '' : 's')
          + (payload.reconciliation ? ' reconciled at prior location' : ' physically removed here');
        if (gps) message += ' · GPS ±' + Math.round(Number(gps.accuracy_m || 0) * 3.280839895) + ' ft';
        setFeedback('success', message);
      }

      const method = pendingCaptureMethod;
      resetAssetEntryForNextScan();
      if (parkStaging()) {
        setParkGuide(identity);
        el('park-destination')?.scrollIntoView({block:'center'});
      }
      if (parkStaging() && !result.queued && result.movement?.setup_movement_event_id &&
          result.movement.asset_id === identity.asset_id && result.movement.movement_action === 'CONTAINER_MOVE') {
        offerStageActions(identity,method,payload.destination_location_note);
      }
      if (scannerActive) {
        feedback.textContent += ' · SCANNER READY — scan next asset';
      }
    } catch (error) {
      setFeedback('warning', identity.identity + ' — ' + (error.message || error));
    } finally {
      recording = false;
      renderScannerLayoutState();
      renderRecordReadiness();
    }
  }

  async function handleIdentity(raw, captureMethod) {
    clearStageActions();
    if (['load','receive'].includes(movementMode.value)) el('workshop-home').hidden = true;
    const identity = parseIdentity(raw);
    if (!identity) {
      setFeedback('blocked', 'INVALID IDENTITY — expected CONT:<id>, DISP:<id>, CTRL:<id>, or a permanent scan URL.');
      restoreScannerCapture();
      return;
    }
    notePhysicalInput(captureMethod,identity.identity);
    manualInput.value = identity.identity;
    await selectIdentity(identity, captureMethod);
    restoreScannerCapture();
  }

  function pauseScannerForTyping(label) {
    if (!scannerActive) return;
    clearScanTimer();
    scanBuffer = '';
    scannerStatus.textContent = 'Scanner paused — ' + label;
  }

  function restoreScannerCapture() {
    if (tool.open) return;
    if (!scannerActive) return;
    clearScanTimer();
    scanBuffer = '';
    const active = document.activeElement;
    if (active && active.blur) active.blur();
    if (pendingIdentity) {
      scannerStatus.textContent = 'Scanner paused — record or clear ' + pendingIdentity.identity;
      return;
    }
    scannerStatus.textContent = 'Scanner ready — no field focus needed';
  }

  function finishScannerTypingOnEnter(event) {
    if (!scannerActive || event.key !== 'Enter') return;
    event.preventDefault();
    event.currentTarget.blur();
  }

  function resetAssetEntryForNextScan() {
    clearPending();
    manualInput.value = '';
    knownReference.value = '';
    renderParkStep();
    locationNote.value = '';
    restoreScannerCapture();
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
    // Do not let a barcode or its Enter suffix choose a job in the mode dialog.
    if (el('choose-mode').open) {
      if (event.key.length === 1 || event.key === 'Enter') {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (tool.open) return;
    if (!scannerActive || pendingIdentity || event.defaultPrevented || event.isComposing) return;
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
      clearStageActions();
      scanBuffer += event.key;
      scheduleScanReset();
    }
  }

  async function searchAssets() {
    const q = String(searchInput.value || '').trim();
    if (!q) return;
    searchResults.textContent = 'Searching…';
    try {
      const data = await apiJson('../api/setup/movements/search?q=' + encodeURIComponent(q), {cache: 'no-store'});
      const rows = Array.isArray(data.assets) ? data.assets : [];
      searchResults.innerHTML = '';
      if (!rows.length) {
        searchResults.textContent = 'No matching Container or Display.';
        return;
      }
      rows.forEach(function (row) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = row.identity + ' — ' + (row.label || '');
        button.addEventListener('click', function () {
          void handleIdentity(row.identity, 'TOUCH_SELECT');
        });
        searchResults.appendChild(button);
      });
    } catch (error) {
      searchResults.textContent = 'Search unavailable — ' + (error.message || error);
    }
  }

  function stopScanner() {
    clearStageActions();
    // Never change the meaning of a pending scan on Stop.
    if (scannerActive && !pendingIdentity && !reviewing) setMode('');
    scannerActive = false;
    clearScanTimer();
    scanBuffer = '';
    scannerToggle.textContent = 'Start Scanner';
    scannerStatus.textContent = 'Scanner off';
    renderScannerLayoutState();
    cameraToggle.disabled = false;
    cameraStatus.textContent = 'Camera off';
  }

  async function toggleScanner() {
    if (scannerActive) {
      stopScanner();
      setFeedback('ready', 'Scanner off — use manual entry, Find, camera, or start the scanner again.');
      return;
    }

    if (!await chooseMode()) return;
    if (!modeAllowed()) return setFeedback('blocked','This mode requires authorization. Live packing and receiving are disabled in training.');
    await stopCamera();
    scannerActive = true;
    clearScanTimer();
    scanBuffer = '';
    scannerToggle.textContent = 'Stop Scanner';
    renderScannerLayoutState();
    cameraToggle.disabled = true;
    cameraStatus.textContent = 'Camera disabled while scanner is on';
    restoreScannerCapture();
    setFeedback(
      'ready',
      pendingIdentity
        ? 'SCANNER PAUSED — record or clear ' + pendingIdentity.identity
        : (parkStaging() || isTool()) ? 'SCANNER READY — scan a Container or Kit' : 'SCANNER READY — scan a Container or Display'
    );
  }

  async function stopCamera() {
    if (cameraFrame) cancelAnimationFrame(cameraFrame);
    cameraFrame = null;
    if (cameraStream) cameraStream.getTracks().forEach(function (track) { track.stop(); });
    cameraStream = null;
    renderScannerLayoutState();
    cameraVideo.srcObject = null;
    cameraPanel.hidden = true;
    cameraToggle.textContent = 'Scan with Camera';
    cameraStatus.textContent = 'Camera off';
  }

  async function scanCameraFrame() {
    if (!cameraStream || !barcodeDetector) return;
    try {
      const codes = await barcodeDetector.detect(cameraVideo);
      if (codes && codes.length) {
        const raw = String(codes[0].rawValue || '');
        const identity = parseIdentity(raw);
        if (identity) {
          await stopCamera();
          await handleIdentity(raw, 'CAMERA_SCAN');
          return;
        }
      }
    } catch (_error) {}
    if (cameraStream) cameraFrame = requestAnimationFrame(scanCameraFrame);
  }

  async function startCamera() {
    if (scannerActive) {
      setFeedback('warning', 'Stop Scanner before using the camera.');
      return;
    }
    if (cameraStream) {
      await stopCamera();
      return;
    }
    if (!await chooseMode()) return;
    if (!modeAllowed()) return setFeedback('blocked','This mode requires authorization. Live packing and receiving are disabled in training.');
    if (!('BarcodeDetector' in window)) {
      setFeedback('warning', 'This browser does not support direct camera barcode detection. Use the normal MSB Scan app, Zebra, Find, or manual entry.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setFeedback('warning', 'Camera access is unavailable in this browser.');
      return;
    }

    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const formats = supported.indexOf('qr_code') >= 0 ? ['qr_code'] : supported;
      barcodeDetector = new window.BarcodeDetector({formats: formats});
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: {ideal: 'environment'}},
        audio: false
      });
      renderScannerLayoutState();
      cameraVideo.srcObject = cameraStream;
      await cameraVideo.play();
      cameraPanel.hidden = false;
      cameraToggle.textContent = 'Stop Camera';
      cameraStatus.textContent = 'Camera scanning';
      cameraFrame = requestAnimationFrame(scanCameraFrame);
    } catch (error) {
      await stopCamera();
      setFeedback('warning', 'Camera start failed — ' + (error.message || error));
    }
  }

  async function syncQueue() {
    if (trainingMode || syncing || !navigator.onLine) return;
    syncing = true;
    try {
      const rows = await queueRows();
      for (const row of rows) {
        // Never replay a former operator's queue under a different session.
        const owner = String(row.captured_operator_email || '').trim().toLowerCase();
        if (!owner || owner !== String(access?.authenticated_email || '').trim().toLowerCase()) {
          setFeedback('blocked', 'Queue held for the original operator. Switch operator before retrying.');
          break;
        }
        try {
          await postMovement(Object.assign({}, row, {offline_captured: true}));
          await deleteQueue(row.client_event_id);
        } catch (error) {
          if (!error.httpStatus || error.httpStatus >= 500) break;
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
      await reviewQueue();
    } finally {
      syncing = false;
    }
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      await navigator.serviceWorker.register('service-worker.js', {scope: './'});
      await navigator.serviceWorker.ready;
    } catch (_error) {}
  }

  // A hardware scanner, camera, search or manual entry shares one session.
  // Opening the page never assumes the previous user's choice.
  async function chooseMode(changing = false) {
    if (!seasonYear()) { setFeedback('blocked','Choose an available Setup season first.'); return false; }
    if (!changing && movementMode.value) return true;
    const dialog = el('choose-mode');
    if (dialog.open) return false;
    el('mode-season').textContent = seasonYear() + (changing
      ? ' · Current mode · ' + el('current-job').textContent + ' · Scanner stays on'
      : ' show · Choose your job');
    for (const button of dialog.querySelectorAll('button:not([value=cancel])')) {
      button.disabled = changing && !modeAllowed(button.value);
    }
    dialog.returnValue = 'cancel';
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
    dialog.showModal();
    await closed;
    if (!['park', 'normal', 'pack', 'inquiry', 'load', 'receive'].includes(dialog.returnValue)) return false;
    if (changing) {
      if (!scannerActive || recording || reviewing || pendingIdentity || !modeAllowed(dialog.returnValue)) return false;
      if (dialog.returnValue === movementMode.value) return true;
      resetAssetEntryForNextScan();
    }
    setMode(dialog.returnValue);
    return true;
  }

  el('change-mode').onclick = async () => {
    if (!scannerActive || recording || reviewing || pendingIdentity) return;
    if (scanBuffer || manualInput.value.trim() || locationNote.value.trim() || knownReference.value) {
      setFeedback('warning','Finish the entry or clear the label, Stage or note before changing mode.');
      return;
    }
    el('change-mode').disabled = true;
    try {
      await chooseMode(true);
      restoreScannerCapture();
    } finally {
      renderScannerLayoutState();
    }
  };

  function setMode(value) {
    clearStageActions();
    el('workshop-home').hidden = true;
    movementMode.value = value;
    renderScannerLayoutState();
    locationPanel.hidden = isTool();
    el('mode-help').hidden = !isTool();
    el('inquiry-download').hidden = value !== 'inquiry' && value !== 'park';
    if (value==='inquiry' || value==='park') { inquiryStatus(); void refreshInquiry(); }
    el('mode-help').textContent = value === 'load' ? 'Scan each unit as it goes onto the trailer. Verify missed packing checks here or pause to set aside.' : value === 'receive' ? 'Scan once at unloading. Each released Container or Kit records arrival automatically and shows Home.' : value === 'pack' ? 'Online packing · scan the Container or Kit first.' : 'Read only · scan a Container or Kit to see packing destinations and expected contents.';
    el('park-help').hidden = !parkStaging();
    el('park-next').hidden = true;
    pendingPanel.querySelector('.eyebrow').textContent = parkStaging() ? '3 · Review park location' : '3 · Contents, review and record';
    el('movement-reference-label').textContent = parkStaging() ? 'Current Stage' : 'Known park reference';
    if (parkStaging()) {
      void loadParkStages();
      startGps();
    } else {
      stageRequest++;
      populateReferenceSelect();
      if (watchId !== null) stopGps();
    }
    movementMode.blur();
    setFeedback('ready', parkStaging() ? 'PARK STAGING · ' + seasonYear() + ' · scan a Container or Kit' : (modeNames[value] || 'Choose mode') + ' · ready');
  }

  seasonSelect.addEventListener('change', function () {
    if (scannerActive || cameraStream || pendingIdentity || recording || reviewing) {
      seasonSelect.value = String(seasonYear() || '');
      return;
    }
    resetAssetEntryForNextScan();
    if (!seasonSelect.value) {
      activeSeasonYear = null;
      movementMode.value = '';
      renderScannerLayoutState();
      setFeedback('blocked','Choose an available Setup season first.');
      return;
    }
    setSeason(Number(seasonSelect.value));
    setMode(movementMode.value);
    setFeedback('ready', 'Show season ' + seasonYear() + ' — ready');
  });

  movementMode.addEventListener('change', function () {
    resetAssetEntryForNextScan();
    setMode(movementMode.value);
  });

  manualInput.addEventListener('input',clearStageActions);
  locationNote.addEventListener('input',clearStageActions);
  knownReference.addEventListener('change',clearStageActions);
  // Use, Enter and soft-keyboard Go all submit the typed ID. Keep manual
  // entry separate from physical scans and from the location confirmation.
  manualForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (manualInput.value.trim()) void handleIdentity(manualInput.value, 'MANUAL_ENTRY');
  });
  manualInput.addEventListener('focus', function () {
    pauseScannerForTyping('manual identity entry');
  });
  manualInput.addEventListener('blur', restoreScannerCapture);
  searchGo.addEventListener('click', function () {
    void searchAssets().finally(restoreScannerCapture);
  });
  searchInput.addEventListener('focus', function () {
    pauseScannerForTyping('Find field active');
  });
  searchInput.addEventListener('blur', restoreScannerCapture);
  searchInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void searchAssets().finally(restoreScannerCapture);
    }
  });
  scannerToggle.addEventListener('click', function () { void toggleScanner(); });
  cameraToggle.addEventListener('click', function () { void startCamera(); });
  gpsToggle.addEventListener('click', function () {
    if (watchId === null) startGps();
    else stopGps();
  });
  el('park-review').addEventListener('click', function () {
    if (parkStaging() && pendingIdentity && knownReference.value && !recordHere.disabled) recordHere.click();
  });
  recordHere.addEventListener('click', function () { void recordPending(false); });
  returnHome.addEventListener('click', function () { void recordPending(true); });
  clearPendingButton.addEventListener('click', function () {
    if (recording || reviewing) return;
    resetAssetEntryForNextScan();
    setFeedback(
      'ready',
      scannerActive
        ? 'SCANNER READY — scan a Container or Display'
        : 'READY — scan, search, or choose an asset'
    );
  });
  el('movement-review-cancel').addEventListener('click', () => reviewDialog.close('cancel'));
  el('movement-review-confirm').addEventListener('click', () => reviewDialog.close('record'));
  knownReference.addEventListener('focus', function () {
    pauseScannerForTyping('choosing a park reference');
  });
  knownReference.addEventListener('change', function () {
    renderRecordReadiness();
    restoreScannerCapture();
    if (knownReference.value) showParkControls();
  });
  knownReference.addEventListener('blur', restoreScannerCapture);
  locationNote.addEventListener('focus', function () {
    pauseScannerForTyping('typing location note');
  });
  locationNote.addEventListener('input', renderRecordReadiness);
  locationNote.addEventListener('keydown', finishScannerTypingOnEnter);
  locationNote.addEventListener('blur', restoreScannerCapture);
  trainingEnter.addEventListener('click', enterTrainingMode);
  trainingExit.addEventListener('click', exitTrainingMode);
  el('back-setup').addEventListener('click', function () {
    location.href = '../';
  });
  document.addEventListener('keydown', captureKeydown, true);
  window.addEventListener('online', function () {
    updateNetwork();
    void syncQueue();
    void loadReferenceSet();
    void refreshInquiry();
    if (parkStaging() && !knownReference.value) void loadParkStages();
  });
  window.addEventListener('offline', () => { updateNetwork(); paintParkGuide(); });
  window.addEventListener('pagehide', function () {
    stopScanner();
    void stopCamera();
  });
  window.setInterval(function () { renderGps(); }, 1000);

  async function initialize() {
    configureInputPreference();
    movementMode.value = '';
    applyTrainingMode();
    renderScannerLayoutState();
    stopGps();
    updateNetwork();
    await refreshQueueState();
    void registerServiceWorker();
    try {
      try { await loadAccess(); } finally { await reviewQueue(); }
      await resolveSeason();
    } catch (error) {
      setFeedback('blocked', error.message || error);
      return;
    }
    void reviewQueue();
    void refreshInquiry();
    await loadReferenceSet();
    if (navigator.onLine && !trainingMode) void syncQueue();

    const requested = pageParams.get('asset');
    if (requested && seasonYear()) {
      const identity = parseIdentity(requested);
      if (identity) {
        await handleIdentity(requested, 'TOUCH_SELECT');
      } else {
        setFeedback('warning', 'The supplied Record Location asset was not a valid CONT:/DISP:/CTRL: identity.');
      }
    }
  }

  void initialize();
})();

