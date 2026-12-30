(() => {
  'use strict';

  const qs = new URLSearchParams(location.search);
  const seasonSelect = document.getElementById('season-select');
  const dateFilter = document.getElementById('date-filter');
  const pickStatusFilter = document.getElementById('pick-status-filter');
  const showDelayedPicks = document.getElementById('show-delayed-picks');
  const summary = document.getElementById('summary');
  const pickList = document.getElementById('pick-list');
  const statusLine = document.getElementById('status-line');
  const generatedAt = document.getElementById('generated-at');
  const overridePanel = document.getElementById('manager-override-panel');
  const overrideForm = document.getElementById('manager-override-form');
  const overrideContainerSearch = document.getElementById('override-container-search');
  const overrideContainerId = document.getElementById('override-container-id');
  const overrideContainerResults = document.getElementById('override-container-results');
  const overridePickBy = document.getElementById('override-pick-by');
  const overrideNeededFor = document.getElementById('override-needed-for');
  const overrideDestinationStage = document.getElementById('override-destination-stage');
  const overrideReason = document.getElementById('override-reason');
  const overrideMessage = document.getElementById('override-message');
  const overrideTitle = document.getElementById('manager-override-title');
  const overrideSubmit = document.getElementById('override-submit');
  const overrideEditCancel = document.getElementById('override-edit-cancel');

  let readiness = null;
  let access = null;
  let containerCatalog = [];
  let stageCatalog = [];
  const settledPickEvidence = new Map();
  let editingOverrideContainerId = null;

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function commandOptions(method, payload) {
    return {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-MSB-Setup-Command': '1'
      },
      body: JSON.stringify(payload)
    };
  }

  function todayIso() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const part = name => parts.find(item => item.type === name).value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }

  function noSundayPickDate(value) {
    if (!value) return value;
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return value;
    if (parsed.getUTCDay() === 0) {
      parsed.setUTCDate(parsed.getUTCDate() - 1);
      return parsed.toISOString().slice(0, 10);
    }
    return value;
  }

  function normalizeOverridePickBy() {
    if (!overridePickBy?.value) return;
    const normalized = noSundayPickDate(overridePickBy.value);
    if (normalized !== overridePickBy.value) {
      overridePickBy.value = normalized;
      overrideMessage.textContent = `Sunday is not a pick day. Pick By moved to Saturday, ${formatDate(normalized)}.`;
    }
  }

  function containerSearchText(row) {
    return [
      row.container_description,
      `CONT:${row.container_id}`,
      row.container_id,
      row.home_location_code
    ].filter(Boolean).join(' ').toLowerCase();
  }

  function containerSearchLabel(row) {
    const name = row.container_description || `Container ${row.container_id}`;
    const home = row.home_location_code ? ` · ${row.home_location_code}` : '';
    return `${name} · CONT:${row.container_id}${home}`;
  }

  function selectOverrideContainer(row) {
    overrideContainerId.value = String(row.container_id);
    overrideContainerSearch.value = row.container_description || `Container ${row.container_id}`;
    overrideContainerResults.hidden = true;
    overrideContainerResults.innerHTML = '';
  }

  function resetOverrideForm() {
    editingOverrideContainerId = null;
    overrideContainerId.value = '';
    overrideContainerSearch.value = '';
    overrideContainerSearch.disabled = false;
    overrideContainerResults.hidden = true;
    overrideContainerResults.innerHTML = '';
    overridePickBy.value = noSundayPickDate(todayIso());
    overrideNeededFor.value = '';
    overrideDestinationStage.value = '';
    overrideReason.value = '';
    if (overrideTitle) overrideTitle.textContent = 'Add Container to Pick List';
    if (overrideSubmit) overrideSubmit.textContent = 'Add Override';
    if (overrideEditCancel) overrideEditCancel.hidden = true;
  }

  function beginEditOverride(containerId) {
    if (!access?.can_manage_setup) return;
    const item = (readiness?.physical_items || []).find(
      (row) => row.physical_type === 'CONTAINER' && Number(row.physical_id) === Number(containerId)
    );
    const override = Array.isArray(item?.manager_overrides) ? item.manager_overrides[0] : null;
    if (!item || !override) {
      overrideMessage.textContent = `Manager override for Container ${containerId} is no longer active.`;
      return;
    }

    editingOverrideContainerId = Number(containerId);
    overrideContainerId.value = String(containerId);
    overrideContainerSearch.value = item.label || `Container ${containerId}`;
    overrideContainerSearch.disabled = true;
    overrideContainerResults.hidden = true;
    overrideContainerResults.innerHTML = '';
    overridePickBy.value = override.pick_by_date || '';
    overrideNeededFor.value = override.needed_for_date || '';
    overrideDestinationStage.value = override.destination_stage_id == null
      ? ''
      : String(override.destination_stage_id);
    overrideReason.value = override.override_reason || '';
    if (overrideTitle) overrideTitle.textContent = 'Edit Manager Pick Override';
    if (overrideSubmit) overrideSubmit.textContent = 'Update Override';
    if (overrideEditCancel) overrideEditCancel.hidden = false;
    overrideMessage.textContent = `Editing Manager override for Container ${containerId}. Change Pick By / Needed For and save.`;
    overridePanel?.scrollIntoView({behavior: 'smooth', block: 'start'});
  }

  function demandedContainerIds() {
    return new Set(
      (readiness?.physical_items || [])
        .filter((item) => item.physical_type === 'CONTAINER')
        .map((item) => Number(item.physical_id))
    );
  }

  function renderContainerSearchResults() {
    if (!overrideContainerSearch || !overrideContainerResults) return;
    overrideContainerId.value = '';
    const query = overrideContainerSearch.value.trim().toLowerCase();
    if (!query) {
      overrideContainerResults.hidden = true;
      overrideContainerResults.innerHTML = '';
      return;
    }

    const demanded = demandedContainerIds();
    const matching = containerCatalog
      .filter((row) => containerSearchText(row).includes(query));
    const eligible = matching.filter((row) => Number(row.goes_to_endpoint_id) !== 1);
    const matches = eligible
      .filter((row) => !demanded.has(Number(row.container_id)))
      .slice(0, 12);

    let emptyMessage = 'No matching Containers';
    if (!eligible.length && matching.length) {
      emptyMessage = 'Matching Containers are marked Workshop and cannot be added to the park Pick List.';
    } else if (!matches.length && eligible.length) {
      emptyMessage = 'All matching eligible Containers are already on the Pick List.';
    }

    overrideContainerResults.innerHTML = matches.length
      ? matches.map((row) => `
          <button type="button" class="container-search-result" data-container-id="${esc(row.container_id)}">
            <strong>${esc(row.container_description || `Container ${row.container_id}`)}</strong>
            <span>CONT:${esc(row.container_id)}${row.home_location_code ? ` · Home ${esc(row.home_location_code)}` : ''}</span>
          </button>`).join('')
      : `<div class="container-search-empty">${esc(emptyMessage)}</div>`;
    overrideContainerResults.hidden = false;

    overrideContainerResults.querySelectorAll('.container-search-result').forEach((button) => {
      button.addEventListener('click', () => {
        const id = Number(button.dataset.containerId);
        const row = containerCatalog.find((candidate) => Number(candidate.container_id) === id);
        if (row) selectOverrideContainer(row);
      });
    });
  }

  async function loadContainerCatalog() {
    if (!access?.can_manage_setup) return;
    const response = await fetch('../api/setup/containers/source-options', {cache: 'no-store'});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    containerCatalog = Array.isArray(data.containers) ? data.containers : [];
    containerCatalog.sort((a, b) => {
      const left = String(a.container_description || '').toLowerCase();
      const right = String(b.container_description || '').toLowerCase();
      const nameCompare = left.localeCompare(right, undefined, {numeric: true});
      return nameCompare || Number(a.container_id || 0) - Number(b.container_id || 0);
    });
  }

  async function loadDestinationStages() {
    if (!access?.can_manage_setup || !overrideDestinationStage) return;
    const response = await fetch('../api/setup/stages', {cache: 'no-store'});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    stageCatalog = Array.isArray(data.stages) ? data.stages : [];
    overrideDestinationStage.innerHTML =
      '<option value="">Select destination Stage</option>' +
      stageCatalog.map((stage) => (
        `<option value="${esc(stage.stage_id)}">${esc(stage.stage_key)} — ${esc(stage.stage_name || 'Unnamed Stage')}</option>`
      )).join('');
  }

  function applyAccess() {
    if (!overridePanel) return;
    const status = String(readiness?.session?.session_status || '').toUpperCase();
    overridePanel.hidden = !Boolean(
      access?.can_manage_setup
      && readiness?.session
      && !['COMPLETE', 'HISTORICAL_VERIFICATION'].includes(status)
    );
  }

  function seasonFromUrl() {
    const raw = qs.get('season_year') || '2026';
    return /^\d{4}$/.test(raw) ? raw : '2026';
  }

  function reasonNeededForDate(reason) {
    if (reason?.reason_type === 'MANAGER_OVERRIDE') {
      return reason.manager_override_needed_for
        || reason.work_date
        || reason.manager_override_pick_by
        || reason.target_staged_by
        || '';
    }
    return reason?.work_date || '';
  }

  function itemReasonsForDate(item, date) {
    const reasons = Array.isArray(item.reasons) ? item.reasons : [];
    if (!date) return reasons;
    return reasons.filter((reason) => reasonNeededForDate(reason) === date);
  }

  function stageScene(reason) {
    const stage = [reason.stage_key, reason.stage_name].filter(Boolean).join(' — ');
    return [stage, reason.scene_name].filter(Boolean).join(' / ') || 'Site-wide / no Stage';
  }

  function itemMoved(item) {
    const observation = item?.current_observation || {};
    const movementStatus = String(observation.movement_status || '').toUpperCase();
    if (movementStatus === 'RETURNED') return false;
    if ([
      'PICKED',
      'LOADED',
      'IN_TRANSIT',
      'DELIVERED',
      'UNLOADED',
      'STAGED',
      'PLACED',
      'RELOCATED',
      'CONTAINER_MOVE',
      'DISPLAY_MOVE',
      'TASK_UNLOAD'
    ].includes(movementStatus)) return true;
    return !movementStatus && Boolean(observation.last_movement_event_id);
  }

  function itemDelayed(item) {
    return Boolean(item?.pick_delayed && item?.pick_delay);
  }

  function formatObservedAt(value) {
    if (!value) return '';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString('en-US', {timeZone: 'America/Chicago'});
  }

  function formatDate(value) {
    if (!value) return '—';
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return String(value);
    return parsed.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'numeric',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    });
  }

  function currentLocationText(item) {
    const o = item.current_observation || {};
    if (o.current_stage_key || o.current_stage_name) {
      const stage = [o.current_stage_key, o.current_stage_name].filter(Boolean).join(' — ');
      return o.current_location_note ? `${stage} · ${o.current_location_note}` : stage;
    }
    if (o.current_location_note) return o.current_location_note;
    return 'Current location not resolved';
  }

  function pickStatusHtml(item) {
    if (itemDelayed(item)) {
      return `<span class="pick-status delayed">DELAYED — DO NOT PICK YET</span><span class="pick-status-detail">${esc(item.pick_delay?.delay_reason || 'Temporary Pick List delay')}</span>`;
    }
    if (!itemMoved(item)) {
      return '<span class="pick-status needs-pick">NEEDS PICK</span>';
    }
    const o = item.current_observation || {};
    const when = formatObservedAt(o.last_observed_at) || 'time unavailable';
    const movementStatus = String(o.movement_status || '').toUpperCase();
    const label = movementStatus
      ? movementStatus.replaceAll('_', ' ')
      : 'PICKED / MOVED';
    return `<span class="pick-status picked">${esc(label)}</span><span class="pick-status-detail">${esc(when)}</span>`;
  }

  function destinationText(reasons) {
    const destinations = new Set();
    for (const reason of reasons) {
      const stage = stageScene(reason);
      if (stage && stage !== 'Site-wide / no Stage') destinations.add(stage);
      if (reason.override_destination) destinations.add(reason.override_destination);
    }
    if (!destinations.size) return 'Destination not resolved';
    return [...destinations].join(' · ');
  }

  function compactStageScene(reason) {
    const stage = reason.stage_name || reason.stage_key || '';
    return [stage, reason.scene_name].filter(Boolean).join(' / ') || 'Site-wide';
  }

  function compactOverrideDestination(value) {
    const text = String(value || '');
    const split = text.indexOf(' — ');
    return split >= 0 ? text.slice(split + 3) : text;
  }

  function destinationPrintText(reasons) {
    const destinations = new Set();
    for (const reason of reasons) {
      if (reason.reason_type === 'MANAGER_OVERRIDE' && reason.override_destination) {
        destinations.add(compactOverrideDestination(reason.override_destination));
        continue;
      }
      const stage = compactStageScene(reason);
      if (stage && stage !== 'Site-wide') destinations.add(stage);
    }
    if (!destinations.size) return 'Unresolved';
    return [...destinations].join(' · ');
  }

  function formatDatePrint(value) {
    if (!value) return '—';
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return String(value);
    return parsed.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC'
    });
  }

  function reasonText(r) {
    if (r.reason_type === 'MANAGER_OVERRIDE') {
      const timing = [
        r.manager_override_pick_by ? `Pick by ${formatDate(r.manager_override_pick_by)}` : '',
        r.manager_override_needed_for ? `Needed for ${formatDate(r.manager_override_needed_for)}` : ''
      ].filter(Boolean).join(' · ');
      return [
        'Manager early-pick override',
        r.override_destination || '',
        timing,
        r.manager_override_reason || r.reason_detail || '',
        r.manager_override_actor ? `Set by ${r.manager_override_actor}` : ''
      ].filter(Boolean).join(' — ');
    }

    const parts = [
      `Day ${r.setup_day_number ?? '?'} · ${r.work_date || ''} · ${r.shift_code || ''} · Crew ${r.crew_lane || '?'}`,
      stageScene(r),
      r.task_name || 'Unnamed task',
      r.reason_label || r.reason_type || ''
    ].filter(Boolean);
    if (r.extra_material_name) {
      const qty = [r.quantity_required, r.quantity_uom].filter(Boolean).join(' ');
      parts.push([qty, r.extra_material_name].filter(Boolean).join(' '));
    }
    return parts.join(' — ');
  }

  function humanReadableIdentity(item) {
    if (item.physical_type === 'CONTAINER') {
      return `C${String(item.physical_id ?? '').padStart(3, '0')}`;
    }
    return item.identity || `DISP:${item.physical_id ?? ''}`;
  }

  function qrPayload(item) {
    const type = item.physical_type === 'DISPLAY' ? 'DISP' : 'CONT';
    return `https://db.sheboyganlights.org/scan/${type}/${item.physical_id}`;
  }

  function renderQrCodes() {
    document.querySelectorAll('.pick-qr[data-payload]').forEach((target) => {
      const payload = target.dataset.payload || '';
      target.innerHTML = '';
      if (!payload) return;
      if (typeof QRCode !== 'function') {
        target.textContent = 'QR unavailable';
        return;
      }
      new QRCode(target, {
        text: payload,
        width: 96,
        height: 96,
        colorDark: '#000000',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.M
      });
    });
  }

  function populateDates() {
    const current = dateFilter.value;
    const dates = [...new Set((readiness?.physical_items || [])
      .flatMap(i => (i.reasons || []).map(reasonNeededForDate))
      .filter(Boolean))].sort();
    dateFilter.innerHTML = '<option value="">All scheduled dates</option>' +
      dates.map(d => `<option value="${esc(d)}">${esc(formatDate(d))}</option>`).join('');
    if (dates.includes(current)) dateFilter.value = current;
  }

  function scopedPhysicalItems(date = dateFilter?.value || '') {
    return (readiness?.physical_items || []).filter(
      (item) => itemReasonsForDate(item, date).length
    );
  }

  function containersPickedCount(date = dateFilter?.value || '') {
    if (td) return (readiness?.items||[]).filter(u=>u.route==='IN_TRANSIT').length;
    return scopedPhysicalItems(date).filter(
      (item) => item.physical_type === 'CONTAINER'
        && Boolean(item.current_observation?.has_pick_event)
    ).length;
  }

  function physicalItemKey(assetType, assetId) {
    return String(assetType || '').toUpperCase() + ':' + Number(assetId);
  }

  function applySettledPickEvidence() {
    const items = readiness?.physical_items || [];
    const presentKeys = new Set();

    for (const item of items) {
      const key = physicalItemKey(item.physical_type, item.physical_id);
      presentKeys.add(key);
      const evidence = settledPickEvidence.get(key);
      if (!evidence) continue;

      if (itemMoved(item)) {
        settledPickEvidence.delete(key);
        continue;
      }

      item.current_observation = Object.assign(
        {},
        item.current_observation || {},
        evidence
      );
    }

    for (const key of [...settledPickEvidence.keys()]) {
      if (!presentKeys.has(key)) settledPickEvidence.delete(key);
    }
  }

  function settlePicked(identity, movement) {
    if (td) {
      const unit=readiness.items.find(u=>u.container_id===identity.asset_id);
      if (unit) unit.route='IN_TRANSIT';
      readiness.physical_items=readiness.physical_items.filter(i=>i.physical_id!==identity.asset_id);
      renderTD();
      return;
    }
    const key = physicalItemKey(identity.asset_type, identity.asset_id);
    settledPickEvidence.set(key, {
      movement_status: String(movement?.movement_status || movement?.movement_action || 'PICKED').toUpperCase(),
      last_movement_event_id: movement?.setup_movement_event_id || null,
      last_observed_at: movement?.occurred_at || new Date().toISOString(),
      has_pick_event: true
    });
    applySettledPickEvidence();
    render();
  }

  function renderSummary(date) {
    const scopedItems = scopedPhysicalItems(date);
    const cards = [
      ['Items to pick', scopedItems.filter(i => !itemMoved(i) && !itemDelayed(i)).length],
      ['Delayed items', scopedItems.filter(i => !itemMoved(i) && itemDelayed(i)).length],
      ['Items already moved', scopedItems.filter(itemMoved).length],
      ['Containers picked', containersPickedCount(date)]
    ];
    summary.innerHTML = cards.map(([label, value]) =>
      `<div class="summary-card"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`
    ).join('');
    document.dispatchEvent(new CustomEvent('msb-pick-list-rendered'));
  }

  function itemDates(item, reasons, selectedDate) {
    const pickBy = selectedDate
      ? (reasons.map(r => r.target_staged_by).filter(Boolean).sort()[0] || item.target_staged_by)
      : item.target_staged_by;
    const neededFor = selectedDate || item.earliest_needed_for_work;
    const override = Array.isArray(item.manager_overrides) ? item.manager_overrides[0] : null;
    const neededForText = item.override_only && override && !override.needed_for_date
      ? 'Manager override'
      : formatDate(neededFor);
    return {pickBy, neededFor, neededForText};
  }

  function rackLocationParts(locationCode) {
    const code = String(locationCode || '').trim().toUpperCase();
    const match = /^R([A-Z]+)(\d+)-([A-Z]+)(?:-(\d+))?$/.exec(code);
    if (!match) {
      return {
        rack: false,
        row: code || '\uffff',
        column: Number.MAX_SAFE_INTEGER,
        level: '\uffff',
        slot: Number.MAX_SAFE_INTEGER,
        raw: code
      };
    }
    return {
      rack: true,
      row: match[1],
      column: Number(match[2]),
      level: match[3],
      slot: match[4] == null ? Number.MAX_SAFE_INTEGER : Number(match[4]),
      raw: code
    };
  }

  function compareHomeLocations(a, b) {
    const left = rackLocationParts(a.home_location_code);
    const right = rackLocationParts(b.home_location_code);
    if (left.rack !== right.rack) return left.rack ? -1 : 1;
    const rowCompare = left.row.localeCompare(right.row, undefined, {numeric: true});
    if (rowCompare) return rowCompare;
    if (left.column !== right.column) return left.column - right.column;
    const levelCompare = left.level.localeCompare(right.level, undefined, {numeric: true});
    if (levelCompare) return levelCompare;
    if (left.slot !== right.slot) return left.slot - right.slot;
    const rawCompare = left.raw.localeCompare(right.raw, undefined, {numeric: true});
    if (rawCompare) return rawCompare;
    return Number(a.physical_id || 0) - Number(b.physical_id || 0);
  }

  function comparePickListOrder(a, b, selectedDate) {
    const leftDates = itemDates(a, itemReasonsForDate(a, selectedDate), selectedDate);
    const rightDates = itemDates(b, itemReasonsForDate(b, selectedDate), selectedDate);

    const pickByCompare = String(leftDates.pickBy || '\uffff')
      .localeCompare(String(rightDates.pickBy || '\uffff'));
    if (pickByCompare) return pickByCompare;

    const neededForCompare = String(leftDates.neededFor || '\uffff')
      .localeCompare(String(rightDates.neededFor || '\uffff'));
    if (neededForCompare) return neededForCompare;

    return compareHomeLocations(a, b);
  }

  function overrideBadgeHtml(item) {
    const overrides = Array.isArray(item.manager_overrides) ? item.manager_overrides : [];
    if (!overrides.length) return '';
    return '<div class="override-state"><span class="override-badge">MANAGER OVERRIDE</span></div>';
  }


  function delayActionHtml(item) {
    if (!access?.can_manage_setup || item.physical_type !== 'CONTAINER' || itemMoved(item)) return '';
    if (itemDelayed(item)) {
      return `<div class="delay-state no-print"><button type="button" class="small secondary resume-pick" data-container-id="${esc(item.physical_id)}">Resume Pick</button></div>`;
    }
    if (!item.pick_delay_eligible) return '';
    return `<div class="delay-state no-print"><button type="button" class="small secondary delay-pick" data-container-id="${esc(item.physical_id)}">Delay Pick</button></div>`;
  }

  async function setPickDelay(containerId, delayed) {
    if (!access?.can_manage_setup) return;
    try {
      if (delayed) {
        const reason = window.prompt(
          'Why delay this pick? This is temporary Pick List logistics only and will be removed when the requiring task is scheduled.',
          ''
        );
        if (reason === null) return;
        if (!reason.trim()) {
          window.alert('A short temporary delay reason is required.');
          return;
        }
        const response = await fetch(
          '../api/setup/material-readiness/delays',
          commandOptions('POST', {
            season_year: Number(seasonSelect.value),
            container_id: Number(containerId),
            delay_reason: reason.trim()
          })
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      } else {
        const response = await fetch(
          `../api/setup/material-readiness/delays/${encodeURIComponent(containerId)}`,
          commandOptions('DELETE', {season_year: Number(seasonSelect.value)})
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      }
      await load();
    } catch (error) {
      overrideMessage.textContent = error.message || error;
    }
  }

  async function submitOverride(event) {
    event.preventDefault();
    if (!access?.can_manage_setup) return;
    overrideMessage.textContent = 'Saving Manager override…';
    const containerId = Number(overrideContainerId.value);
    if (!containerId) {
      overrideMessage.textContent = 'Select a Container from the search results.';
      overrideContainerSearch?.focus();
      return;
    }
    normalizeOverridePickBy();
    try {
      const response = await fetch(
        '../api/setup/material-readiness/overrides',
        commandOptions('POST', {
          season_year: Number(seasonSelect.value),
          container_id: containerId,
          pick_by_date: overridePickBy.value,
          needed_for_date: overrideNeededFor.value || null,
          destination_stage_id: Number(overrideDestinationStage.value),
          override_reason: overrideReason.value.trim()
        })
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      const wasEditing = editingOverrideContainerId === containerId;
      overrideMessage.textContent = wasEditing
        ? `Manager override for Container ${containerId} updated.`
        : `Container ${containerId} added to Pick List demand.`;
      resetOverrideForm();
      await load();
    } catch (error) {
      overrideMessage.textContent = error.message || error;
    }
  }

  async function cancelOverride(containerId) {
    if (!access?.can_manage_setup) return;
    if (!window.confirm(`Cancel the Manager Pick List override for Container ${containerId}? Schedule-derived demand, if any, will remain.`)) {
      return;
    }
    try {
      const response = await fetch(
        `../api/setup/material-readiness/overrides/${encodeURIComponent(containerId)}`,
        commandOptions('DELETE', {season_year: Number(seasonSelect.value)})
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      overrideMessage.textContent = `Manager override for Container ${containerId} cancelled.`;
      if (editingOverrideContainerId === Number(containerId)) resetOverrideForm();
      await load();
    } catch (error) {
      overrideMessage.textContent = error.message || error;
    }
  }

  function renderItems(date) {
    const status = pickStatusFilter?.value || 'ALL';
    const items = (readiness?.physical_items || []).filter((item) => {
      if (!itemReasonsForDate(item, date).length) return false;
      if (!showDelayedPicks?.checked && itemDelayed(item)) return false;
      if (status === 'OUTSTANDING') return !itemMoved(item);
      if (status === 'MOVED') return itemMoved(item);
      return true;
    }).sort((a, b) => comparePickListOrder(a, b, date));

    if (!items.length) {
      pickList.innerHTML = '<div class="empty">No physical demand resolves from the selected scheduled work.</div>';
      return items;
    }

    const rows = items.map((item) => {
      const reasons = itemReasonsForDate(item, date);
      const dates = itemDates(item, reasons, date);
      const payload = qrPayload(item);
      return `
        <tbody class="pick-record">
          <tr class="pick-row">
            <td class="pick-identity-cell">
              <div class="identity">${esc(humanReadableIdentity(item))}</div>
              ${item.label ? `<div class="item-label">${esc(item.label)}</div>` : ''}
              <button type="button" class="movement-select no-print" data-identity="${esc(item.identity)}">Use in Scanner</button>
              <div class="pick-state">${pickStatusHtml(item)}</div>
              ${itemDelayed(item) ? '<div class="print-delay-badge">DELAYED — DO NOT PICK YET</div>' : ''}
              ${delayActionHtml(item)}
              ${overrideBadgeHtml(item)}
            </td>
            <td class="location-cell">
              <div class="home-location-code">${esc(item.home_location_code || 'Not recorded')}</div>
              ${item.home_location_code ? `<div class="home-location-payload">LOC:${esc(item.home_location_code)}</div>` : ''}
            </td>
            <td class="destination-cell">
              <span class="screen-value">${esc(destinationText(reasons))}</span>
              <span class="print-value">${esc(destinationPrintText(reasons))}</span>
            </td>
            <td class="date-cell pick-by-cell">
              <strong class="screen-value">${esc(formatDate(dates.pickBy))}</strong>
              <strong class="print-value">${esc(formatDatePrint(dates.pickBy))}</strong>
            </td>
            <td class="date-cell needed-for-cell">
              <span class="screen-value">${esc(dates.neededForText)}</span>
              <span class="print-value">${esc(
                dates.neededForText === 'Manager override'
                  ? 'Override'
                  : formatDatePrint(dates.neededFor)
              )}</span>
            </td>
            <td class="qr-cell">
              <div class="pick-qr" data-payload="${esc(payload)}" aria-label="QR for ${esc(humanReadableIdentity(item))}"></div>
            </td>
          </tr>
          <tr class="pick-reasons-row">
            <td colspan="6">
              <details class="reasons">
                <summary>${reasons.length} reason${reasons.length === 1 ? '' : 's'} this item is needed</summary>
                <ul class="reason-list">
                  ${reasons.map(r => `<li>${esc(reasonText(r))}</li>`).join('')}
                </ul>
              </details>
            </td>
          </tr>
        </tbody>`;
    }).join('');

    pickList.innerHTML = `
      <div class="pick-table-wrap">
        <table class="pick-table">
          <thead>
            <tr>
              <th>Container / Display</th>
              <th>Home Location</th>
              <th>Destination</th>
              <th>Pick By</th>
              <th>Needed For</th>
              <th>QR Code</th>
            </tr>
          </thead>
          ${rows}
        </table>
      </div>`;

    renderQrCodes();
    document.querySelectorAll('.delay-pick').forEach((button) => {
      button.addEventListener('click', () => {
        void setPickDelay(Number(button.dataset.containerId), true);
      });
    });
    document.querySelectorAll('.resume-pick').forEach((button) => {
      button.addEventListener('click', () => {
        void setPickDelay(Number(button.dataset.containerId), false);
      });
    });
    document.querySelectorAll('.movement-select').forEach((button) => {
      button.addEventListener('click', () => {
        document.dispatchEvent(new CustomEvent('msb-movement-select', {
          detail: {identity: button.dataset.identity}
        }));
      });
    });
    return items;
  }

  // Keep demand by operation. A stale October override is never a Takedown request.
  const operation = document.getElementById('td-operation');
  const localDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago'}).format(new Date());
  const defaultTD = seasonFromUrl()==='2026' && localDay>='2026-12-26';
  const td = qs.get('operation') ? qs.get('operation')==='TAKEDOWN' : defaultTD;
  operation.value = td ? 'TAKEDOWN' : 'SETUP';
  operation.onchange = () => {
    const url = new URL(location.href);
    url.searchParams.set('operation',operation.value);
    location.href = url.toString();
  };
  const manage = document.getElementById('td-manage');
  manage.onclick = () => {location.href='../material-status/?operation=TAKEDOWN&season_year='+seasonSelect.value;};
  const groups = {WORKSHOP:'Workshop picks',IN_TRANSIT:'In transit',PARK:'In-park moves',VERIFY:'Verify location',
    HOLD:'No empty delivery · Display or trailer power',SHARED:'Shared stops · review order',IN_PLACE:'At required Stage'};
  // Route shortcuts share the existing Status filter. Keep the scanner running
  // and return to the list header even when the operator was many rows down.
  let verifyOpen=false;
  const transitButton=document.getElementById('td-view-transit');
  function showRoute(route) {
    pickStatusFilter.value=route;
    renderTD();
    const panel=document.getElementById('pick-mode-panel');
    (panel.hidden ? summary : panel).scrollIntoView({block:'start'});
  }
  if (td) {
    pickList.addEventListener('click',event=>{
      const toggle=event.target.closest('#td-toggle-verify');
      if (!toggle) return;
      verifyOpen=!verifyOpen;
      toggle.setAttribute('aria-expanded',String(verifyOpen));
      toggle.textContent=verifyOpen ? 'Hide list' : 'Show list';
    });
    summary.addEventListener('click',event=>{
      const card=event.target.closest('button[data-route]');
      if (card) showRoute(card.dataset.route);
    });
    transitButton.onclick=()=>showRoute(pickStatusFilter.value==='IN_TRANSIT' ? '' : 'IN_TRANSIT');
  }
  function renderTD() {
    const all=readiness.items.filter(u=>!dateFilter.value || u.stops.some(s=>(s.needed_date||s.delivery_date)===dateFilter.value));
    const rows=all.filter(u=>!pickStatusFilter.value || u.route===pickStatusFilter.value);
    const stage=id=>readiness.stages.find(s=>s.stage_id===id)?.stage_name || 'Check Stage';
    statusLine.textContent='Takedown · '+seasonSelect.value+' show · '+rows.length+' physical units';
    // Count each unit once, even if scheduled work is added after an override.
    const source = u => u.scan_picker_name ? 'Material Handler Override' : u.manual ? 'Manual Override' : 'Scheduled Demand';
    document.querySelector('.section-heading .eyebrow').textContent='Takedown · Pick List sources';
    const sources=document.getElementById('td-sources');
    sources.hidden=false;
    sources.textContent =
      ['Scheduled Demand','Manual Override','Material Handler Override']
        .map(name=>name+' · '+rows.filter(u=>source(u)===name).length).join('   |   ');
    document.querySelector('.section-heading h2').textContent='Physical items to pull / stage';
    transitButton.hidden=false;
    transitButton.textContent=pickStatusFilter.value==='IN_TRANSIT' ? 'Show all' : 'View in transit';
    summary.innerHTML=Object.entries({'':'All material',...groups}).map(([key,title])=>{
      const count=key ? all.filter(u=>u.route===key).length : all.length;
      const selected=key===pickStatusFilter.value;
      return `<button type="button" class="summary-card" data-route="${key}" aria-pressed="${selected}">
        <strong>${count}</strong><span>${esc(title)} ${selected?'✓':'›'}</span></button>`;
    }).join('');
    pickList.innerHTML=Object.entries(groups).map(([key,title])=>{
      const units=rows.filter(u=>u.route===key);
      if (!units.length) return '';
      const verify=key==='VERIFY';
      const toggle=verify && !pickStatusFilter.value ?
        `<button type="button" class="no-print" id="td-toggle-verify" aria-controls="td-verify-list"
          aria-expanded="${verifyOpen}">${verifyOpen?'Hide list':'Show list'}</button>` : '';
      const hint=verify ? '<p>Current location unconfirmed. Check where the unit is before moving it.</p>' : '';
      return `<h2>${title} · ${units.length}</h2>${hint}${toggle}
        <div ${verify?'id="td-verify-list"':''} class="pick-table-wrap"><table class="pick-table">
        <thead><tr><th>Container / Kit</th><th>Home Location</th><th>Destination</th><th>Pick By</th><th>Needed For</th><th>QR Code</th></tr></thead>`+units.map(u=>{
        const from=u.route==='WORKSHOP' ? 'Workshop' : u.current_stage || u.current_location_note || u.movement_status || 'Unknown';
        const next=u.stops[0];
        const qr=qrPayload({physical_type:'CONTAINER',physical_id:u.container_id});
        return `<tbody class="pick-record"><tr class="pick-row"><td class="pick-identity-cell">
          <div class="identity">C${String(u.container_id).padStart(3,'0')}</div><div class="item-label">${esc(u.description)}</div>
          <div class="pick-state"><strong>${esc(title)}</strong> · ${source(u)}${u.scan_picker_name?' · '+esc(u.scan_picker_name):''}</div>
          ${u.route_note?'<div>'+esc(u.route_note)+'</div>':''}</td>
          <td><strong>${esc(u.location_code||'Unknown')}</strong><div>Last known · ${esc(from)}${u.last_movement_at?' · '+esc(formatObservedAt(u.last_movement_at)):''}</div></td>
          <td>${key==='SHARED'?[...new Set(u.stops.map(s=>s.stage_id))].map(id=>esc(stage(id))).join('<br>'):esc(stage(next.stage_id))}</td>
          <td>${esc(next.delivery_date)}</td><td>${esc(next.needed_date||"—")}</td>
          <td class="qr-cell"><div class="pick-qr" data-payload="${esc(qr)}"></div></td></tr>
          <tr class="pick-reasons-row"><td colspan="6"><details class="reasons"><summary>${esc(next.reason)} · ${u.stops.length} request(s)</summary>
          ${u.stops.map(s=>`<p>${esc(stage(s.stage_id))} · Deliver by ${esc(s.delivery_date)}${s.needed_date?" · Needed "+esc(s.needed_date):""} · ${esc(s.reason)}</p>`).join('')}</details></td></tr></tbody>`;
      }).join('')+'</table></div>';
    }).join('') || '<p>No Takedown demand for this selection. Schedule a Stage or request a Manager override.</p>';
    renderQrCodes();

    generatedAt.textContent=navigator.onLine?'':'Offline · cached planning data';
    // Refresh the active scanner from the same rows, including newly added units.
    document.dispatchEvent(new CustomEvent('msb-pick-list-rendered'));
  }
  async function loadTD(year) {
    const response=await fetch('../api/setup/scheduling-board/takedown/materials?season_year='+year,{cache:'no-store'});
    const data=await response.json();
    if (!response.ok || !data.materials || String(data.materials.session?.season_year)!==year)
      throw new Error(data.error||'Check Takedown season');
    readiness=data.materials;
    readiness.physical_items=readiness.items.filter(u=>u.route==='WORKSHOP').map(u=>({
      physical_type:'CONTAINER',physical_id:u.container_id,current_observation:{movement_status:'RETURNED'}
    }));
    dateFilter.closest('label').firstChild.textContent='Work date / manual Pick By ';
    const prior=dateFilter.value;
    dateFilter.replaceChildren(new Option('All scheduled dates',''));
    for(const d of [...new Set(readiness.items.flatMap(u=>u.stops.map(s=>s.needed_date||s.delivery_date)))].sort()) dateFilter.add(new Option(d,d));
    dateFilter.value=prior;
    const priorRoute=pickStatusFilter.value;
    pickStatusFilter.replaceChildren(new Option('All material',''),...Object.entries(groups).map(([k,v])=>new Option(v,k)));
    pickStatusFilter.value=Object.hasOwn(groups,priorRoute)?priorRoute:'';
    showDelayedPicks.closest('label').hidden=true;
    renderTD();
  }

  function render() {
    if (!readiness) return;
    if (td) return renderTD();
    const date = dateFilter.value;
    const items = renderItems(date);
    renderSummary(date);
    generatedAt.textContent = `Generated ${new Date().toLocaleString('en-US', {timeZone: 'America/Chicago'})}`;
    statusLine.textContent = readiness.session
      ? `Live ${readiness.session.season_year} schedule → physical Pick List.`
      : 'No Setup Session exists for this season.';
  }

  async function load() {
    const year = seasonSelect.value;
    if (td) return loadTD(year);
    statusLine.textContent = 'Loading live scheduled material demand…';
    const response = await fetch(`../api/setup/material-readiness?season_year=${encodeURIComponent(year)}`, {cache: 'no-store'});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    readiness = data.readiness;
    applySettledPickEvidence();
    populateDates();
    applyAccess();
    render();
  }

  async function loadAccess() {
    const response = await fetch('../api/setup/access', {cache: 'no-store'});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    access = data.access || {};
    manage.hidden = !access.can_manage_setup || qs.get('training')==='1';
    const identity = document.getElementById('pick-user-identity');
    if (identity) {
      // Display only the existing server-authenticated identity; textContent
      // keeps names/emails as text and never trusts URL or scanner input.
      const user = access.display_name || access.authenticated_email;
      identity.textContent = user ? `Signed in: ${user}` : 'Signed-in user unavailable';
    }
    applyAccess();
    await Promise.all([loadContainerCatalog(), loadDestinationStages()]);
  }

  const season = seasonFromUrl();
  for (const year of ['2025', '2026']) {
    const option = document.createElement('option');
    option.value = year;
    option.textContent = year;
    option.selected = year === season;
    seasonSelect.appendChild(option);
  }

  seasonSelect.addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('season_year', seasonSelect.value);
    location.href = url.toString();
  });
  dateFilter.addEventListener('change', render);
  pickStatusFilter?.addEventListener('change', render);
  showDelayedPicks?.addEventListener('change', render);
  overrideForm?.addEventListener('submit', (event) => { void submitOverride(event); });
  overrideEditCancel?.addEventListener('click', () => {
    resetOverrideForm();
    overrideMessage.textContent = 'Override edit cancelled.';
  });
  overrideContainerSearch?.addEventListener('input', renderContainerSearchResults);
  overrideContainerSearch?.addEventListener('focus', renderContainerSearchResults);
  overridePickBy?.addEventListener('change', normalizeOverridePickBy);
  document.addEventListener('click', (event) => {
    if (
      overrideContainerResults
      && !overrideContainerResults.hidden
      && !overrideContainerSearch?.contains(event.target)
      && !overrideContainerResults.contains(event.target)
    ) {
      overrideContainerResults.hidden = true;
    }
  });
  document.getElementById('print-button').addEventListener('click', () => window.print());
  document.getElementById('back-button').addEventListener('click', () => {
    location.href = `../?season_year=${encodeURIComponent(seasonSelect.value)}`;
  });

  function showError(error) {
    if (!access) {
      const identity = document.getElementById('pick-user-identity');
      if (identity) identity.textContent = 'Unable to verify signed-in user';
    }
    statusLine.textContent = `Pick List unavailable: ${error.message || error}`;
    pickList.innerHTML = '';
  }

  window.MSBSetupPickList = Object.freeze({
    takedown: td,
    reload: () => load(),
    readiness: () => readiness,
    access: () => access,
    itemMoved,
    itemDelayed,
    containersPickedCount,
    settlePicked
  });

  if (overridePickBy && !overridePickBy.value) overridePickBy.value = noSundayPickDate(todayIso());
  Promise.all([loadAccess(), load()])
    .then(() => {
      document.dispatchEvent(new CustomEvent('msb-pick-list-ready'));
    })
    .catch(showError);
})();
