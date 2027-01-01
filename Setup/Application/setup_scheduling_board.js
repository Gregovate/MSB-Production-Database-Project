/* Setup #205 rolling Scheduling Board.
   This upgrades the legacy V0.3 Plan / Schedule surface without changing the
   Reusable Setup Task Catalog or the #132 Report Work implementation. */

const setupBoard205State = {
  board: { session: null, work_days: [], crews: [], captain_candidates: [], work_orders: [], tasks: [], assignments: [], dependencies: [] },
  dragged: null,
  selectedAssignmentIds: new Set(),
  lastSelectedAssignmentId: null,
  editSeasonTaskId: null,
  editPlanningTaskId: null,
  editPlanningReusableTaskId: null,
  editAnnualHoldTaskId: null,
  seasonPlacementOriginal: {
    prerequisiteId: null,
    downstreamId: null,
    extraPrerequisiteNames: [],
    extraDownstreamNames: []
  },
  scheduleTarget: null,
  finderCompact: null,
  tabletPane: 'board',
  scheduledSearchOpen: false,
  workDaySelection: new Set(),
  workDayCalendarMonth: null,
  workDayPickerExpanded: false,
  dragAutoScrollPane: null,
  dragAutoScrollClientY: null,
  dragAutoScrollFrame: null
};

// Crew edits commit automatically through the existing protected PATCH endpoint.
// Per-crew serialization prevents an older asynchronous response overwriting a
// Captain or shift count selected while the previous request was in flight.
const board205CrewAutosaveState = new Map();

const SETUP_BOARD205_TYPICAL_AM_MINUTES = 180;

function board205Esc(value) {
  return escapeHtml(value == null ? '' : String(value));
}

function board205Task(sessionTaskId) {
  return (setupBoard205State.board.tasks || []).find(
    (task) => Number(task.setup_session_task_id) === Number(sessionTaskId)
  );
}

function board205SeasonPlacementState(sessionTaskId) {
  const targetId = Number(sessionTaskId || 0);
  const target = board205Task(targetId);
  const targetOrder = Number(target?.planned_order ?? 0);

  const prerequisiteRows = (setupBoard205State.board.dependencies || [])
    .filter((dep) => Number(dep.setup_session_task_id) === targetId)
    .map((dep) => ({ dep, task: board205Task(dep.prerequisite_setup_session_task_id) }))
    .filter((row) => row.task)
    .sort((a, b) => (
      Number(b.task?.planned_order ?? -1) - Number(a.task?.planned_order ?? -1)
      || Number(b.task?.setup_session_task_id ?? 0) - Number(a.task?.setup_session_task_id ?? 0)
    ));

  const downstreamRows = (setupBoard205State.board.dependencies || [])
    .filter((dep) => Number(dep.prerequisite_setup_session_task_id) === targetId)
    .map((dep) => ({ dep, task: board205Task(dep.setup_session_task_id) }))
    .filter((row) => row.task)
    .sort((a, b) => (
      Number(a.task?.planned_order ?? 999999) - Number(b.task?.planned_order ?? 999999)
      || Number(a.task?.setup_session_task_id ?? 0) - Number(b.task?.setup_session_task_id ?? 0)
    ));

  const prerequisite = prerequisiteRows.find((row) => Number(row.task.planned_order ?? -1) <= targetOrder)
    || prerequisiteRows[0]
    || null;
  const downstream = downstreamRows.find((row) => Number(row.task.planned_order ?? 999999) >= targetOrder)
    || downstreamRows[0]
    || null;

  return {
    prerequisiteId: prerequisite ? Number(prerequisite.task.setup_session_task_id) : null,
    downstreamId: downstream ? Number(downstream.task.setup_session_task_id) : null,
    extraPrerequisiteNames: prerequisiteRows
      .filter((row) => row !== prerequisite)
      .map((row) => row.task.task_name),
    extraDownstreamNames: downstreamRows
      .filter((row) => row !== downstream)
      .map((row) => row.task.task_name)
  };
}

function board205SeasonPlannedOrder(prerequisiteId, downstreamId, currentTask = null) {
  const priorTask = prerequisiteId ? board205Task(prerequisiteId) : null;
  const downstreamTask = downstreamId ? board205Task(downstreamId) : null;
  const priorOrder = priorTask?.planned_order == null ? null : Number(priorTask.planned_order);
  const downstreamOrder = downstreamTask?.planned_order == null ? null : Number(downstreamTask.planned_order);

  if (priorOrder != null && downstreamOrder != null) {
    return downstreamOrder > priorOrder + 1
      ? Math.floor((priorOrder + downstreamOrder) / 2)
      : priorOrder + 1;
  }
  if (priorOrder != null) return priorOrder + 1;
  if (downstreamOrder != null) return Math.max(0, downstreamOrder - 1);
  return currentTask?.planned_order == null ? null : Number(currentTask.planned_order);
}

function board205Assignment(assignmentId) {
  return (setupBoard205State.board.assignments || []).find(
    (item) => Number(item.setup_work_day_task_id) === Number(assignmentId)
  );
}

function board205PruneAssignmentSelection() {
  const movable = new Set(
    (setupBoard205State.board.assignments || [])
      .filter((item) => !item.historical_locked)
      .map((item) => Number(item.setup_work_day_task_id))
  );
  setupBoard205State.selectedAssignmentIds.forEach((assignmentId) => {
    if (!movable.has(Number(assignmentId))) {
      setupBoard205State.selectedAssignmentIds.delete(Number(assignmentId));
    }
  });
  if (
    setupBoard205State.lastSelectedAssignmentId != null
    && !movable.has(Number(setupBoard205State.lastSelectedAssignmentId))
  ) {
    setupBoard205State.lastSelectedAssignmentId = null;
  }
}

function board205ClearAssignmentSelection(updateUi = true) {
  setupBoard205State.selectedAssignmentIds.clear();
  setupBoard205State.lastSelectedAssignmentId = null;
  if (updateUi) board205UpdateAssignmentSelectionUi();
}

function board205UpdateAssignmentSelectionUi() {
  board205PruneAssignmentSelection();
  document.querySelectorAll('.setup-board205-assignment').forEach((card) => {
    const assignmentId = Number(card.dataset.assignmentId || 0);
    card.classList.toggle(
      'selected',
      setupBoard205State.selectedAssignmentIds.has(assignmentId)
    );
  });
  const count = document.getElementById('setup-board205-selection-count');
  if (!count) return;
  const selectedCount = setupBoard205State.selectedAssignmentIds.size;
  count.hidden = selectedCount === 0;
  count.textContent = selectedCount
    ? `${selectedCount} task${selectedCount === 1 ? '' : 's'} selected · drag any selected task to move the group`
    : '';
}

function board205SelectAssignmentCard(card, event) {
  if (!card || !appState.access?.can_manage_setup) return;
  const assignmentId = Number(card.dataset.assignmentId || 0);
  const item = board205Assignment(assignmentId);
  if (!assignmentId || !item || item.historical_locked) return;

  const toggle = Boolean(event.ctrlKey || event.metaKey);
  const cards = [
    ...document.querySelectorAll(
      '#setup-board205-days .setup-board205-assignment[draggable="true"]'
    )
  ];

  if (event.shiftKey && setupBoard205State.lastSelectedAssignmentId != null) {
    const anchorIndex = cards.findIndex(
      (candidate) => Number(candidate.dataset.assignmentId || 0)
        === Number(setupBoard205State.lastSelectedAssignmentId)
    );
    const currentIndex = cards.indexOf(card);
    if (anchorIndex >= 0 && currentIndex >= 0) {
      if (!toggle) setupBoard205State.selectedAssignmentIds.clear();
      const start = Math.min(anchorIndex, currentIndex);
      const end = Math.max(anchorIndex, currentIndex);
      cards.slice(start, end + 1).forEach((candidate) => {
        const candidateId = Number(candidate.dataset.assignmentId || 0);
        if (candidateId) setupBoard205State.selectedAssignmentIds.add(candidateId);
      });
    } else {
      if (!toggle) setupBoard205State.selectedAssignmentIds.clear();
      setupBoard205State.selectedAssignmentIds.add(assignmentId);
    }
  } else if (toggle) {
    if (setupBoard205State.selectedAssignmentIds.has(assignmentId)) {
      setupBoard205State.selectedAssignmentIds.delete(assignmentId);
    } else {
      setupBoard205State.selectedAssignmentIds.add(assignmentId);
    }
  } else {
    setupBoard205State.selectedAssignmentIds.clear();
    setupBoard205State.selectedAssignmentIds.add(assignmentId);
  }

  setupBoard205State.lastSelectedAssignmentId = assignmentId;
  board205UpdateAssignmentSelectionUi();
}

function board205AssignmentVisualSortKey(item) {
  const day = (setupBoard205State.board.work_days || []).find(
    (row) => Number(row.setup_work_day_id) === Number(item.setup_work_day_id)
  );
  const crew = board205CrewRow(item.setup_work_day_crew_id);
  const shiftRank = { MORNING: 1, AFTERNOON: 2, ALL_DAY: 3 };
  return [
    day?.work_date || item.work_date || '9999-12-31',
    Number(crew?.crew_number ?? 999999),
    shiftRank[item.shift_code] || 9,
    Number(item.sort_order) || 0,
    Number(item.setup_work_day_task_id) || 0
  ];
}

function board205CompareAssignmentVisualOrder(a, b) {
  const ak = board205AssignmentVisualSortKey(a);
  const bk = board205AssignmentVisualSortKey(b);
  return ak[0].localeCompare(bk[0])
    || ak[1] - bk[1]
    || ak[2] - bk[2]
    || ak[3] - bk[3]
    || ak[4] - bk[4];
}

function board205SelectedAssignmentItems() {
  return [...setupBoard205State.selectedAssignmentIds]
    .map(board205Assignment)
    .filter((item) => item && !item.historical_locked)
    .sort(board205CompareAssignmentVisualOrder);
}

function board205CrewRow(crewId) {
  return (setupBoard205State.board.crews || []).find(
    (crew) => Number(crew.setup_work_day_crew_id) === Number(crewId)
  );
}

function board205CaptainCandidate(personId) {
  return (setupBoard205State.board.captain_candidates || []).find(
    (person) => Number(person.person_id) === Number(personId)
  );
}

function board205CaptainOptions(selectedPersonId = null) {
  const selected = selectedPersonId == null ? '' : String(selectedPersonId);
  // A saved Captain may have retired. Never turn that selection into TBD on autosave.
  const current=selected && !board205CaptainCandidate(selected)
    ? (setupBoard205State.board.crews||[]).find(c=>String(c.captain_person_id)===selected) : null;
  const retained=current ? `<option selected value="${selected}">${board205Esc(current.captain_display_name||'Person '+selected)} (existing)</option>` : '';
  return '<option value="">TBD</option>' + retained + (setupBoard205State.board.captain_candidates || []).map((person) => (
    `<option value="${person.person_id}" ${String(person.person_id) === selected ? 'selected' : ''}>${board205Esc(person.display_name)}</option>`
  )).join('');
}

function board205TaskHasReusableCaptain(task, personId) {
  return (task?.reusable_captain_person_ids || []).some(
    (value) => Number(value) === Number(personId)
  );
}

function board205PlacementWarnings(task, crewId, shift, newCrewCount = null) {
  const warnings = [];
  if (!task) return warnings;

  if (task.readiness_state === 'NOT_READY') {
    warnings.push(`Readiness is NOT READY${task.readiness_note ? `: ${task.readiness_note}` : ''}.`);
  }
  if (task.prerequisites_complete === false) {
    warnings.push('One or more hard predecessors are incomplete.');
  }

  const crew = board205CrewRow(crewId);
  const planned = crewId == null ? newCrewCount : board205PlacementCrewCount(crewId, shift);
  const minCrew = task.normal_crew_min == null ? null : Number(task.normal_crew_min);
  if (planned != null && minCrew != null && planned < minCrew) {
    const period = shift === 'MORNING' ? 'AM' : shift === 'AFTERNOON' ? 'PM' : 'selected';
    warnings.push(`SHORT CREW: planned ${period} crew ${planned} / task minimum ${minCrew} — short by ${minCrew - planned}.`);
  }

  // Show projected linear overload before placement; retain the manager override.
  if (shift === 'MORNING' || shift === 'AFTERNOON') {
    const current = board205ShiftWorkload(crewId, shift);
    const raw = task.expected_duration_minutes;
    const minutes = raw == null || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      warnings.push('UNKNOWN DURATION: Cannot prove this crew shift fits available time.');
    } else if (current.known + minutes > current.capacity) {
      const hours = (n) => (n / 60).toFixed(2);
      warnings.push(`OVERLOADED: Projected ${hours(current.known + minutes)} linear hours / ${hours(current.capacity)} available (+${hours(current.known + minutes - current.capacity)} hours over).`);
    }
    if (current.unknown) warnings.push(`${current.unknown} existing task(s) have unknown durations.`);
  }
  return warnings;
}

// Task estimates are required for new work; missing estimates are not invented.
// An existing historical report may allow continuation without rewriting locked estimates.
function board205MissingEstimates(task) {
  const missing = [];
  if (!(Number(task?.expected_duration_minutes) > 0)) missing.push('time');
  if (!(Number(task?.normal_crew_min) >= 1)) missing.push('crew size');
  if (!['LIGHT', 'MODERATE', 'HEAVY'].includes(String(task?.effort_level || '').toUpperCase())) missing.push('effort');
  return missing;
}

// Missing planning values belong in the assignment dialog, never a second modal.
function board205NeedsInlinePlanning(task) {
  return board205MissingEstimates(task).length > 0 && !Number(task?.progress_entries || 0)
    && !task?.actual_started_at && !task?.actual_completed_at;
}

function board205ScheduleMessage(message) {
  const notice = document.getElementById('setup-board205-schedule-error');
  if (notice) { notice.textContent = message; notice.hidden = !message; }
}

function board205PopulateInlinePlanning(task) {
  const section = document.getElementById('setup-board205-schedule-planning');
  if (!section) return;
  section.hidden = !board205NeedsInlinePlanning(task);
  for (const [field, key] of Object.entries({min:'normal_crew_min', max:'normal_crew_max',
      minutes:'expected_duration_minutes', effort:'effort_level'})) {
    const input = document.getElementById('setup-board205-schedule-plan-' + field);
    input.value = task?.[key] ?? '';
    input.disabled = section.hidden;
  }
}

function board205InlinePlanningDraft(task) {
  const draft = board205PlanningTaskState(task);
  for (const [field, key] of Object.entries({min:'normal_crew_min', max:'normal_crew_max',
      minutes:'expected_duration_minutes'})) {
    const value = document.getElementById('setup-board205-schedule-plan-' + field).value;
    draft[key] = value === '' ? null : Number(value);
  }
  draft.effort_level = document.getElementById('setup-board205-schedule-plan-effort').value || null;
  return draft;
}

function board205RequireEstimates(task) {
  const missing = board205MissingEstimates(task);
  if (!missing.length) return true;
  // Existing reports lock annual planning in the database. Keep continuation
  // schedulable without rewriting historical estimates or inventing defaults.
  if (Number(task?.progress_entries || 0) > 0 || task?.actual_started_at || task?.actual_completed_at) {
    setAlert(`Historical estimates are locked; missing ${missing.join(', ')} remains TBD for this continuation.`, 'error');
    return true;
  }
  if (document.getElementById('setup-board205-schedule-dialog')?.open) {
    board205ScheduleMessage(`Complete the missing planning information below: ${missing.join(', ')}.`);
    return false;
  }
  setAlert(`Enter estimated ${missing.join(', ')} before scheduling. A rough estimate is enough; save Planning Info, then schedule again.`, 'error');
  document.getElementById('setup-board205-schedule-dialog')?.close();
  board205OpenPlanningInfoDialog(task?.setup_session_task_id);
  return false;
}

function board205ReschedulingLabel(task) {
  const value = task?.percent_complete;
  return value != null && value !== '' && Number.isFinite(Number(value))
    ? `NEEDS RESCHEDULING — ${board205ProgressPercent(task)}% COMPLETE`
    : 'NEEDS RESCHEDULING — WORK INCOMPLETE';
}

function board205ConfirmPlacement(task, crewId, shift, newCrewCount = null) {
  if (!board205RequireEstimates(task)) return false;
  const warnings = board205PlacementWarnings(task, crewId, shift, newCrewCount);
  if (!warnings.length) return true;
  return window.confirm(`${warnings.join('\n\n')}\n\nSchedule this task anyway?`);
}

async function board205MaybeLearnCaptainForTask(task, crewId, captainPersonId = null) {
  if (!task || task.task_origin !== 'REUSABLE') return;
  const crew = board205CrewRow(crewId);
  const personId = captainPersonId ?? crew?.captain_person_id;
  if (personId == null || board205TaskHasReusableCaptain(task, personId)) return;

  const person = board205CaptainCandidate(personId);
  const name = person?.display_name || crew?.captain_display_name || `Person ${personId}`;
  const crewCode = crew?.crew_code || '';
  const confirmed = window.confirm(
    `${name} is Captain of Crew ${crewCode || 'this crew'} but is not currently a reusable Captain for "${task.task_name}".\n\nOK = Add/promote ${name} as a reusable task Captain.\nCancel = Keep the schedule only.\n\nExisting Captains will remain.`
  );
  if (!confirmed) return;

  await api(
    `api/setup/scheduling-board/season-tasks/${task.setup_session_task_id}/crew-captain/${crewId}/promote`,
    commandOptions('POST', {})
  );
}

async function board205MaybeLearnCaptainForCrewAssignments(crewId, captainPersonId) {
  if (captainPersonId == null) return;
  const crew = board205CrewRow(crewId);
  const person = board205CaptainCandidate(captainPersonId);
  const name = person?.display_name || `Person ${captainPersonId}`;
  const taskMap = new Map();

  for (const item of board205CrewSequence(crewId)) {
    const task = board205Task(item.setup_session_task_id);
    if (!task || task.task_origin !== 'REUSABLE' || board205TaskHasReusableCaptain(task, captainPersonId)) continue;
    taskMap.set(Number(task.setup_session_task_id), task);
  }

  const tasks = [...taskMap.values()];
  if (!tasks.length) return;

  const confirmed = window.confirm(
    `${name} is now Captain of Crew ${crew?.crew_code || ''}.\n\nOK = Add/promote ${name} as a reusable Captain for ${tasks.length} reusable task${tasks.length === 1 ? '' : 's'} already assigned to this crew.\nCancel = Keep the Crew Captain assignment only.\n\nExisting Captains will remain.`
  );
  if (!confirmed) return;

  for (const task of tasks) {
    await api(
      `api/setup/scheduling-board/season-tasks/${task.setup_session_task_id}/crew-captain/${crewId}/promote`,
      commandOptions('POST', {})
    );
  }
}


function board205CrewsForDay(dayId) {
  return (setupBoard205State.board.crews || [])
    .filter((crew) => Number(crew.setup_work_day_id) === Number(dayId))
    .sort((a, b) => Number(a.crew_number) - Number(b.crew_number));
}

function board205PlannedCrewForShift(crew, shift) {
  if (!crew) return null;
  const raw = shift === 'MORNING'
    ? crew.am_planned_crew_count
    : shift === 'AFTERNOON'
      ? crew.pm_planned_crew_count
      : null;
  return raw == null ? null : Number(raw);
}

function board205PlacementCrewCount(crewId, shift) {
  const crewNode = document.querySelector(
    `.setup-board205-crew-label[data-crew-id="${Number(crewId)}"]`
  );
  const selector = shift === 'MORNING'
    ? '.setup-board205-crew-am'
    : shift === 'AFTERNOON'
      ? '.setup-board205-crew-pm'
      : null;
  if (crewNode && selector) {
    const value = crewNode.querySelector(selector)?.value;
    if (value !== '' && value != null) return Number(value);
  }
  return board205PlannedCrewForShift(board205CrewRow(crewId), shift);
}

function board205CrewCapacityWarnings(crewId, amCount, pmCount) {
  const warnings = [];
  for (const item of board205CrewSequence(crewId)) {
    const task = board205Task(item.setup_session_task_id);
    if (!task || task.normal_crew_min == null) continue;
    const minCrew = Number(task.normal_crew_min);
    const planned = item.shift_code === 'MORNING'
      ? amCount
      : item.shift_code === 'AFTERNOON'
        ? pmCount
        : null;
    if (planned == null || planned >= minCrew) continue;
    const period = item.shift_code === 'MORNING' ? 'AM' : 'PM';
    warnings.push(
      `${task.task_name}: planned ${period} crew ${planned} / task minimum ${minCrew} — short by ${minCrew - planned}.`
    );
  }
  return warnings;
}

function board205Effort(task) {
  return task?.effort_level ? String(task.effort_level).toUpperCase() : 'EFFORT TBD';
}

function board205CrewSequence(crewId) {
  const rank = { MORNING: 1, AFTERNOON: 2, ALL_DAY: 3 };
  return (setupBoard205State.board.assignments || [])
    .filter((item) => Number(item.setup_work_day_crew_id) === Number(crewId))
    .sort((a, b) => (
      (rank[a.shift_code] || 9) - (rank[b.shift_code] || 9)
      || Number(a.sort_order) - Number(b.sort_order)
      || Number(a.setup_work_day_task_id) - Number(b.setup_work_day_task_id)
    ));
}

function board205TodayKey() {
  // All board boundaries use the park's date, not the browser timezone.
  return nextSetupLocalDate();
}

function board205DayAssignments(day) {
  if (!day) return [];
  return (setupBoard205State.board.assignments || []).filter(
    (item) => Number(item.setup_work_day_id) === Number(day.setup_work_day_id)
  );
}

function board205ExistingWorkDayDates() {
  return new Set(
    (setupBoard205State.board.work_days || [])
      .map((day) => String(day.work_date || '').slice(0, 10))
      .filter(Boolean)
  );
}

function board205CalendarMonthStart() {
  if (setupBoard205State.workDayCalendarMonth) {
    return new Date(setupBoard205State.workDayCalendarMonth + '-01T00:00:00Z');
  }
  const today = nextSetupLocalDate();
  const seasonYear = Number(appState.seasonYear);
  const existing = (setupBoard205State.board.work_days || [])
    .map((day) => String(day.work_date || '').slice(0, 7))
    .filter((value) => value.startsWith(String(seasonYear) + '-'))
    .sort();
  const month = existing.at(-1)
    || (Number(today.slice(0, 4)) === seasonYear
      ? today.slice(0, 7)
      : String(seasonYear) + '-01');
  setupBoard205State.workDayCalendarMonth = month;
  return new Date(month + '-01T00:00:00Z');
}

function board205ApplyWorkDayPickerExpanded() {
  const form = document.getElementById('setup-board205-day-form');
  const body = document.getElementById('setup-board205-work-day-picker-body');
  const toggle = document.getElementById('setup-board205-toggle-work-days');
  if (!form || !body || !toggle) return;
  const expanded = Boolean(setupBoard205State.workDayPickerExpanded);
  form.classList.toggle('expanded', expanded);
  body.hidden = !expanded;
  toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  toggle.textContent = expanded ? 'Hide Work Day Calendar' : '+ Add Work Days';
}

function board205TodayDateKey() {
  return nextSetupLocalDate();
}


function board205RenderWorkDayCalendar() {
  board205ApplyWorkDayPickerExpanded();
  const target = document.getElementById('setup-board205-work-day-calendar');
  const summary = document.getElementById('setup-board205-work-day-selection');
  const submit = document.getElementById('setup-board205-add-work-days');
  if (!target || !summary || !submit) return;

  const existing = board205ExistingWorkDayDates();
  const todayKey = board205TodayDateKey();
  for (const date of [...setupBoard205State.workDaySelection]) {
    if (existing.has(date) || date < todayKey) setupBoard205State.workDaySelection.delete(date);
  }

  const monthStart = board205CalendarMonthStart();
  const year = monthStart.getUTCFullYear();
  const month = monthStart.getUTCMonth();
  const firstDow = monthStart.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const monthLabel = monthStart.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  });

  const cells = [];
  for (let blank = 0; blank < firstDow; blank += 1) {
    cells.push('<span class="setup-board205-calendar-blank" aria-hidden="true"></span>');
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = String(year) + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    const alreadyExists = existing.has(date);
    const inPast = date < todayKey;
    const selected = setupBoard205State.workDaySelection.has(date);
    const weekday = new Date(date + 'T00:00:00Z').toLocaleDateString(undefined, {
      weekday: 'long',
      timeZone: 'UTC'
    });
    cells.push(
      '<button type="button" class="setup-board205-calendar-day' + (selected ? ' selected' : '') + (alreadyExists ? ' existing' : '') + (inPast ? ' past' : '') + '" data-work-date="' + date + '" aria-pressed="' + (selected ? 'true' : 'false') + '" ' + (alreadyExists || inPast ? 'disabled aria-disabled="true"' : '') + ' title="' + (alreadyExists ? 'Work Day already exists' : inPast ? 'Past dates cannot be added as Setup Work Days' : 'Select ' + weekday + ', ' + date) + '"><span>' + day + '</span>' + (alreadyExists ? '<small>Work Day</small>' : inPast ? '<small>Past</small>' : '') + '</button>'
    );
  }

  target.innerHTML =
    '<div class="setup-board205-calendar-head">' +
      '<button id="setup-board205-calendar-prev" type="button" class="small secondary" aria-label="Previous month">‹</button>' +
      '<strong>' + board205Esc(monthLabel) + '</strong>' +
      '<button id="setup-board205-calendar-next" type="button" class="small secondary" aria-label="Next month">›</button>' +
    '</div>' +
    '<div class="setup-board205-calendar-weekdays" aria-hidden="true">' +
      '<span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>' +
    '</div>' +
    '<div class="setup-board205-calendar-grid">' + cells.join('') + '</div>';

  const selectedDates = [...setupBoard205State.workDaySelection].sort();
  summary.textContent = selectedDates.length
    ? String(selectedDates.length) + ' date' + (selectedDates.length === 1 ? '' : 's') + ' selected: ' + selectedDates.join(', ')
    : 'Select one or more dates. Tap a selected date again to remove it.';
  submit.disabled = !selectedDates.length;

  target.querySelector('#setup-board205-calendar-prev')?.addEventListener('click', () => {
    const prior = new Date(Date.UTC(year, month - 1, 1));
    setupBoard205State.workDayCalendarMonth = String(prior.getUTCFullYear()) + '-' + String(prior.getUTCMonth() + 1).padStart(2, '0');
    board205RenderWorkDayCalendar();
  });
  target.querySelector('#setup-board205-calendar-next')?.addEventListener('click', () => {
    const next = new Date(Date.UTC(year, month + 1, 1));
    setupBoard205State.workDayCalendarMonth = String(next.getUTCFullYear()) + '-' + String(next.getUTCMonth() + 1).padStart(2, '0');
    board205RenderWorkDayCalendar();
  });
  target.querySelectorAll('.setup-board205-calendar-day:not(:disabled)').forEach((button) => {
    button.addEventListener('click', () => {
      const date = button.dataset.workDate;
      if (!date || date < board205TodayDateKey() || board205ExistingWorkDayDates().has(date)) return;
      if (setupBoard205State.workDaySelection.has(date)) {
        setupBoard205State.workDaySelection.delete(date);
      } else {
        setupBoard205State.workDaySelection.add(date);
      }
      board205RenderWorkDayCalendar();
    });
  });
}

function board205DayViewState(day) {
  const assignments = board205DayAssignments(day);
  if (!assignments.length) return 'EMPTY';
  // Completed annual tasks are history even if an old assignment has no report.
  return assignments.every(item => nextAssignmentInactive(item, board205Task(item.setup_session_task_id))) ? 'COMPLETED' : 'UNFINISHED';
}

function board205CompactWorkDate(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[2]}/${match[3]}` : (raw || 'date TBD');
}

function board205CompactDayContext(day) {
  const dayNumber = day?.setup_day_number ?? '—';
  const dow = String(day?.day_of_week || '').trim().toUpperCase();
  const date = board205CompactWorkDate(day?.work_date);
  return `D${dayNumber}${dow ? ` · ${dow}` : ''} · ${date}`;
}

function board205ScheduledStageLabel(task) {
  if (task?.stage_id == null) return 'Site-wide / Infrastructure';
  const stageKey = task.stage_key || task.stage_id || '—';
  const stageName = task.stage_name ? ` — ${task.stage_name}` : '';
  const sceneName = task.scene_name ? ` / ${task.scene_name}` : '';
  return `Stage ${stageKey}${stageName}${sceneName}`;
}

function board205ScheduledSearchMatches(query = null) {
  const raw = query == null
    ? document.getElementById('setup-board205-scheduled-search')?.value
    : query;
  const search = String(raw || '').trim().toLowerCase();
  if (!search) return [];
  const terms = search.split(/\s+/).filter(Boolean);

  return [...(setupBoard205State.board.assignments || [])]
    .filter((item) => {
      const task = board205Task(item.setup_session_task_id) || item;
      const day = (setupBoard205State.board.work_days || []).find(
        (row) => Number(row.setup_work_day_id) === Number(item.setup_work_day_id)
      );
      const crew = board205CrewRow(item.setup_work_day_crew_id);
      const haystack = [
        task.task_name || item.task_name || '',
        task.stage_key || item.stage_key || '',
        task.stage_name || item.stage_name || '',
        task.scene_name || item.scene_name || '',
        board205Scope(task),
        crew?.captain_display_name || '',
        crew?.crew_code || '',
        day?.day_of_week || '',
        day?.work_date || '',
        task.setup_task_id == null ? '' : String(task.setup_task_id),
        task.setup_task_id == null ? '' : `task ${task.setup_task_id}`
      ].join(' ').toLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .sort(board205CompareAssignmentOrder);
}

function board205ScheduledSearchLabel(item) {
  const task = board205Task(item.setup_session_task_id) || item;
  const day = (setupBoard205State.board.work_days || []).find(
    (row) => Number(row.setup_work_day_id) === Number(item.setup_work_day_id)
  );
  const crew = board205CrewRow(item.setup_work_day_crew_id);
  const shift = item.shift_code === 'MORNING'
    ? 'AM'
    : item.shift_code === 'AFTERNOON'
      ? 'PM'
      : 'All Day';
  return `${board205ScheduledStageLabel(task)} · ${task.task_name || item.task_name || 'Unnamed task'} · Captain ${crew?.captain_display_name || 'TBD'} — ${board205CompactDayContext(day)} · Crew ${crew?.crew_code || '—'} · ${shift}`;
}

function board205RevealScheduledAssignment(item) {
  if (!item) return;
  const day = (setupBoard205State.board.work_days || []).find(
    (row) => Number(row.setup_work_day_id) === Number(item.setup_work_day_id)
  );
  if (day) {
    const state = board205DayViewState(day);
    const unfinished = document.getElementById('setup-board205-show-unfinished-days');
    const completed = document.getElementById('setup-board205-show-completed-days');
    const empty = document.getElementById('setup-board205-show-empty-days');
    if (state === 'UNFINISHED' && unfinished) unfinished.checked = true;
    if (state === 'COMPLETED' && completed) completed.checked = true;
    if (state === 'EMPTY' && empty) empty.checked = true;
  }
  if (nextAssignmentInactive(item, board205Task(item.setup_session_task_id))) {
    const historyToggle = document.getElementById('setup-board205-show-reported-tasks');
    if (historyToggle) historyToggle.checked = true;
  }

  board205RenderBoard();
  window.requestAnimationFrame(() => {
    const card = document.querySelector(
      `.setup-board205-assignment[data-assignment-id="${Number(item.setup_work_day_task_id)}"]`
    );
    if (!card) return;
    // A search hit must be visible before scroll/focus can reach its card.
    // Expand only its day; preserve the other days' collapsed presentation.
    const dayNode = card.closest('.setup-board205-day');
    const content = dayNode?.querySelector('.setup-board205-day-content');
    if (content) content.hidden = false;
    const toggle = dayNode?.querySelector('.setup-board205-toggle-day');
    if (toggle) {
      toggle.setAttribute('aria-expanded', 'true');
      toggle.textContent = toggle.textContent.replace('▶', '▼');
    }
    if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
    card.focus({ preventScroll: true });
    card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    card.classList.add('scheduled-search-hit');
    window.setTimeout(() => card.classList.remove('scheduled-search-hit'), 2600);
  });
}

function board205CollapseScheduledSearchResults() {
  // Keep dismissal across data reloads; retained query text must not reopen it.
  setupBoard205State.scheduledSearchOpen = false;
  const target = document.getElementById('setup-board205-scheduled-search-results');
  if (target) target.innerHTML = '';
}

function board205RenderScheduledSearch() {
  const target = document.getElementById('setup-board205-scheduled-search-results');
  if (!target) return;
  const input = document.getElementById('setup-board205-scheduled-search');
  const search = String(input?.value || '').trim();
  if (!search || !setupBoard205State.scheduledSearchOpen) {
    target.innerHTML = '';
    return;
  }

  const matches = board205ScheduledSearchMatches(search);
  target.innerHTML = matches.length
    ? matches.map((item) => `
        <button type="button" class="setup-board205-scheduled-search-result"
          data-assignment-id="${board205Esc(item.setup_work_day_task_id)}">
          ${board205Esc(board205ScheduledSearchLabel(item))}
        </button>`
      ).join('')
    : '<div class="setup-board205-scheduled-search-empty">No scheduled task matches that search.</div>';

  target.querySelectorAll('.setup-board205-scheduled-search-result').forEach((button) => {
    button.addEventListener('click', () => {
      const item = board205Assignment(Number(button.dataset.assignmentId || 0));
      board205CollapseScheduledSearchResults();
      board205RevealScheduledAssignment(item);
    });
  });
}

function board205VisibleDays() {
  const showUnfinished = document.getElementById('setup-board205-show-unfinished-days')?.checked !== false;
  const showCompleted = Boolean(document.getElementById('setup-board205-show-completed-days')?.checked);
  const showEmpty = Boolean(document.getElementById('setup-board205-show-empty-days')?.checked);

  return (setupBoard205State.board.work_days || []).filter((day) => {
    const state = board205DayViewState(day);
    if (state === 'UNFINISHED') return showUnfinished;
    if (state === 'COMPLETED') return showCompleted;
    return showEmpty;
  });
}

function board205StopAutoScroll() {
  if (setupBoard205State.dragAutoScrollFrame != null) {
    window.cancelAnimationFrame(setupBoard205State.dragAutoScrollFrame);
  }
  setupBoard205State.dragStillActive = null;
  setupBoard205State.dragAutoScrollPane = null;
  setupBoard205State.dragAutoScrollClientY = null;
  setupBoard205State.dragAutoScrollFrame = null;
}

function board205AutoScrollTick() {
  setupBoard205State.dragAutoScrollFrame = null;
  const pane = setupBoard205State.dragAutoScrollPane;
  const clientY = setupBoard205State.dragAutoScrollClientY;
  if (!pane || clientY == null || !setupBoard205State.dragStillActive?.() || !pane.isConnected) {
    board205StopAutoScroll();
    return;
  }

  const rect = pane.getBoundingClientRect();
  const visibleTop = Math.max(rect.top, 0);
  const visibleBottom = Math.min(rect.bottom, window.innerHeight);
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);
  if (visibleHeight <= 0) {
    board205StopAutoScroll();
    return;
  }

  const edge = Math.min(120, Math.max(72, visibleHeight * 0.16));
  let direction = 0;
  let pressure = 0;

  if (clientY >= visibleTop - 12 && clientY <= visibleTop + edge) {
    direction = -1;
    pressure = Math.min(1, Math.max(0, (visibleTop + edge - clientY) / edge));
  } else if (clientY <= visibleBottom + 12 && clientY >= visibleBottom - edge) {
    direction = 1;
    pressure = Math.min(1, Math.max(0, (clientY - (visibleBottom - edge)) / edge));
  }

  if (direction) {
    const step = 8 + Math.round(34 * pressure);
    pane.scrollTop += direction * step;
  }

  setupBoard205State.dragAutoScrollFrame = window.requestAnimationFrame(board205AutoScrollTick);
}

function board205AutoScrollPane(pane, event, active=()=>Boolean(setupBoard205State.dragged)) {
  if (!pane || !active()) {
    board205StopAutoScroll();
    return;
  }
  setupBoard205State.dragStillActive = active;
  setupBoard205State.dragAutoScrollPane = pane;
  setupBoard205State.dragAutoScrollClientY = event.clientY;
  if (setupBoard205State.dragAutoScrollFrame == null) {
    setupBoard205State.dragAutoScrollFrame = window.requestAnimationFrame(board205AutoScrollTick);
  }
}

function board205AmCapacity(crewId) {
  // Reported assignments are history, not outstanding shift capacity.
  const items = board205CrewSequence(crewId).filter((item) =>
    item.shift_code === 'MORNING' && !nextAssignmentInactive(item, board205Task(item.setup_session_task_id)));
  if (!items.length) {
    return { total: 0, remaining: SETUP_BOARD205_TYPICAL_AM_MINUTES, carryover: 0, known: true };
  }

  let total = 0;
  for (const item of items) {
    const task = board205Task(item.setup_session_task_id) || item;
    const minutes = Number(task.expected_duration_minutes || 0);
    if (minutes <= 0) {
      return { total: null, remaining: null, carryover: null, known: false };
    }
    total += minutes;
  }

  return {
    total,
    remaining: Math.max(SETUP_BOARD205_TYPICAL_AM_MINUTES - total, 0),
    carryover: Math.max(total - SETUP_BOARD205_TYPICAL_AM_MINUTES, 0),
    known: true
  };
}

// #205: Shift capacity uses linear elapsed task duration, not person-hours.
// Keep unknown estimates visible even when known work is already overloaded.
function board205ShiftWorkload(crewId, shift) {
  const items = board205CrewSequence(crewId).filter((item) =>
    item.shift_code === shift && !nextAssignmentInactive(item, board205Task(item.setup_session_task_id)));
  const capacity = shift === 'MORNING' ? 180 : 120;
  let known = 0, unknown = 0, notReady = 0;
  for (const item of items) {
    const task = board205Task(item.setup_session_task_id) || item;
    const raw = task.expected_duration_minutes;
    const minutes = raw == null || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(minutes) || minutes <= 0) unknown++;
    else known += minutes;
    if (task.readiness_state === 'NOT_READY') notReady++;
  }
  return { known, unknown, notReady, capacity, count: items.length, overload: Math.max(0, known - capacity) };
}
function board205WorkloadBanner(crewId, shift) {
  const w = board205ShiftWorkload(crewId, shift);
  if (!w.count) return '';
  const otherShift = shift === 'MORNING' ? 'AFTERNOON' : 'MORNING';
  const other = board205ShiftWorkload(crewId, otherShift);
  const crew = board205CrewRow(crewId);
  const planned = board205PlacementCrewCount(crewId, shift);
  const staffed = crew?.captain_person_id != null && planned != null && planned >= 1;
  const fmt = minutes => (minutes / 60).toFixed(1);
  const extra = Math.max(0, w.known - w.capacity);
  const totalDay = w.known + other.known;
  const totalCapacity = w.capacity + other.capacity;
  const bothLoaded = other.count > 0 && other.known > other.capacity;
  const unknown = w.unknown > 0 || w.notReady > 0;
  let label = '';
  let detail = '';
  if (!staffed) {
    label = 'STAFFING NOT CONFIRMED';
    detail = extra > 0 && !bothLoaded && totalDay <= totalCapacity
      ? ' · needs both shifts'
      : extra > 0 ? ' · exceeds this shift' : '';
  } else if (extra > 0 || bothLoaded) {
    label = 'OVERLOADED';
    detail = bothLoaded ? ' · both shifts overloaded' :
      shift === 'MORNING' && totalDay <= totalCapacity
        ? ' · continue in PM' : ' · exceeds shift capacity';
  } else {
    label = 'SHIFT OK';
    detail = ' · ' + fmt(w.capacity - w.known) + ' hours remain';
  }
  if (unknown) detail += ' · verify estimates/readiness';
  const alert = label !== 'SHIFT OK';
  const color = alert ? '#835900' : '#146044';
  const background = alert ? '#fff6dd' : '#eaf8f0';
  return `<div class="setup-board205-workload-banner" role="status" data-shift="${shift}" style="pointer-events:none;border:2px solid ${color};border-radius:7px;background:${background};color:${color};padding:7px 9px;margin:5px 0;font-weight:800">
    ${label} · ${fmt(w.known)} hours scheduled${detail}
  </div>`;
}
function board205AmCapacityNote(crewId) {
  const capacity = board205AmCapacity(crewId);
  const hasMorningWork = board205CrewSequence(crewId).some((item) => item.shift_code === 'MORNING');
  if (!hasMorningWork) return '';
  if (!capacity.known) {
    return '<div class="setup-board205-capacity-note">AM remaining time unknown — one or more tasks have no reviewed duration.</div>';
  }
  if (capacity.carryover > 0) {
    return `<div class="setup-board205-capacity-note">≈ ${board205Esc(board205Duration(capacity.carryover))} over the typical AM window.</div>`;
  }
  if (capacity.remaining > 0) {
    return `<div class="setup-board205-capacity-note">≈ ${board205Esc(board205Duration(capacity.remaining))} remains in AM.</div>`;
  }
  return '<div class="setup-board205-capacity-note">AM work fills the typical ≈ 9–12 window.</div>';
}

function board205AssignmentSortKey(item) {
  const day = (setupBoard205State.board.work_days || []).find(
    (row) => Number(row.setup_work_day_id) === Number(item.setup_work_day_id)
  );
  const shiftRank = { MORNING: 1, AFTERNOON: 2, ALL_DAY: 3 };
  return [
    day?.work_date || item.work_date || '9999-12-31',
    shiftRank[item.shift_code] || 9,
    Number(item.sort_order) || 0,
    Number(item.setup_work_day_task_id) || 0
  ];
}

function board205CompareAssignmentOrder(a, b) {
  const ak = board205AssignmentSortKey(a);
  const bk = board205AssignmentSortKey(b);
  return ak[0].localeCompare(bk[0]) || ak[1] - bk[1] || ak[2] - bk[2] || ak[3] - bk[3];
}

function board205HeavyWarning(item) {
  const task = board205Task(item?.setup_session_task_id) || item;
  if (String(task?.effort_level || '').toUpperCase() !== 'HEAVY') return null;

  const crew = board205CrewRow(item.setup_work_day_crew_id);
  const captainId = crew?.captain_person_id == null ? null : Number(crew.captain_person_id);
  let sequence;

  if (captainId != null) {
    sequence = (setupBoard205State.board.assignments || [])
      .filter((row) => Number(board205CrewRow(row.setup_work_day_crew_id)?.captain_person_id) === captainId)
      .sort(board205CompareAssignmentOrder);
  } else {
    sequence = board205CrewSequence(item.setup_work_day_crew_id);
  }

  const index = sequence.findIndex(
    (row) => Number(row.setup_work_day_task_id) === Number(item.setup_work_day_task_id)
  );
  if (index <= 0) return null;

  const previous = sequence[index - 1];
  if (Number(previous.setup_session_task_id) === Number(item.setup_session_task_id)) return null;
  const previousTask = board205Task(previous.setup_session_task_id) || previous;
  if (String(previousTask?.effort_level || '').toUpperCase() !== 'HEAVY') return null;

  if (captainId != null) {
    return `HEAVY work follows HEAVY work for Captain ${crew?.captain_display_name || 'this Captain'}.`;
  }
  return 'HEAVY work follows HEAVY work for this crew.';
}

function board205Scope(task) {
  if (!task) return 'Unknown scope';
  if (task.stage_id == null) return 'Site-wide / Infrastructure';
  const stageName = task.stage_name ? ` — ${task.stage_name}` : '';
  const detail = task.scene_name ? ` / ${task.scene_name}` : ' / Stage-level';
  return `Stage ${task.stage_key || '—'}${stageName}${detail}`;
}

function board205Duration(minutes) {
  if (minutes == null || Number(minutes) <= 0) return 'Time not reviewed';
  return typeof formatMinutes === 'function'
    ? formatMinutes(Number(minutes))
    : `${minutes} min`;
}

function board205LaborHours(crewCount, durationMinutes) {
  const crew = Number(crewCount);
  const minutes = Number(durationMinutes);
  if (!Number.isFinite(crew) || crew <= 0 || !Number.isFinite(minutes) || minutes <= 0) return null;
  return (crew * minutes) / 60;
}

function board205LaborHoursText(crewCount, durationMinutes) {
  const hours = board205LaborHours(crewCount, durationMinutes);
  if (hours == null) return 'TBD';
  const shown = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, '');
  return `${shown} person-hour${Number(shown) === 1 ? '' : 's'}`;
}

function board205AssignmentPlannedCrew(item) {
  const crew = board205CrewRow(item?.setup_work_day_crew_id);
  const shiftCrew = board205PlannedCrewForShift(crew, item?.shift_code);
  // An existing crew with NULL shift staffing is explicitly unconfirmed.
  // Historical assignment estimates cannot silently supply a Captain.
  if (crew) return shiftCrew != null && Number(shiftCrew) > 0 ? Number(shiftCrew) : null;
  if (item?.planned_crew_count != null && Number(item.planned_crew_count) > 0) {
    return Number(item.planned_crew_count);
  }
  return null;
}

function board205ProgressPercent(task) {
  const raw = Number(task?.percent_complete || 0);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function board205ProgressGauge(task) {
  const percent = board205ProgressPercent(task);
  if (percent <= 0) return '';
  return `<div class="setup-board205-progress-gauge"
    style="--setup-board205-progress: ${percent}%"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    aria-valuenow="${percent}"
    aria-label="${percent}% complete"
    title="${percent}% complete"></div>`;
}

function board205AuditWhen(value) {
  if (!value) return 'unknown time';
  if (typeof formatTimestamp === 'function') return formatTimestamp(value);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString('en-US', {timeZone: 'America/Chicago'});
}

function board205AuditLine(task) {
  if (!task || task.task_origin !== 'REUSABLE') return '';
  const updatedBy = task.reusable_updated_by_display || task.reusable_updated_by || 'unknown actor';
  return `Updated ${board205AuditWhen(task.reusable_updated_at)} by ${updatedBy}`;
}

function board205Crew(task) {
  if (task.normal_crew_min == null && task.normal_crew_max == null) return 'Crew not reviewed';
  if (task.normal_crew_min != null && task.normal_crew_max != null) {
    return Number(task.normal_crew_min) === Number(task.normal_crew_max)
      ? `Crew ${task.normal_crew_min}`
      : `Crew ${task.normal_crew_min}–${task.normal_crew_max}`;
  }
  return `Crew ${task.normal_crew_min ?? task.normal_crew_max}`;
}

function board205StatusLabel(status) {
  return String(status || '').replaceAll('_', ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function board205StatusBadgeClass(task, catalogReview, hardBlocked, readinessOnly) {
  if (hardBlocked) return 'status-blocked';
  if (task?.board_status === 'READY_TO_SCHEDULE' && board205NeedsInlinePlanning(task)) return 'status-waiting';
  if (readinessOnly) return 'status-waiting';
  const status = catalogReview ? 'CATALOG_ONLY' : String(task?.board_status || '').toUpperCase();
  const classes = {
    READY_TO_SCHEDULE: 'status-ready',
    NEEDS_SCHEDULING_AGAIN: 'status-reschedule',
    SCHEDULED: 'status-scheduled',
    COMPLETE: 'status-complete',
    BLOCKED: 'status-blocked',
    WAITING_ON_WORK_ORDER: 'status-waiting',
    DEFERRED: 'status-deferred',
    CATALOG_ONLY: 'status-catalog'
  };
  return classes[status] || 'status-neutral';
}

function board205TaskDependencies(taskId) {
  return (setupBoard205State.board.dependencies || []).filter(
    (dep) => Number(dep.setup_session_task_id) === Number(taskId)
  );
}

function board205WorkOrderBadge(task) {
  if (!task?.linked_work_order_id) return '';
  const complete = Boolean(task.linked_work_order_completed_at);
  const problem = String(task.linked_work_order_problem || '').trim();
  return `<span class="setup-board205-badge ${complete ? 'wo-complete' : 'wo-open'}" title="${board205Esc(problem)}">WO ${board205Esc(task.linked_work_order_id)} · ${complete ? 'complete' : 'open'}${problem ? ` · ${board205Esc(problem)}` : ''}</span>`;
}

function board205HistoricalReviewMode() {
  return String(setupBoard205State.board.session?.session_status || '').toUpperCase() === 'HISTORICAL_VERIFICATION';
}

function board205BlockingEnabled() {
  const toggle = document.getElementById('setup-board205-blocking-toggle');
  return toggle ? Boolean(toggle.checked) : true;
}

function board205ReadyOnlyEnabled() {
  return Boolean(document.getElementById('setup-board205-ready-only')?.checked);
}

function board205CaptureFinderState() {
  const value = (id) => document.getElementById(id)?.value ?? '';
  const checked = (id) => Boolean(document.getElementById(id)?.checked);

  return {
    stage: value('setup-board205-stage-filter'),
    scene: value('setup-board205-scene-filter'),
    sort: value('setup-board205-sort'),
    search: value('setup-board205-task-search'),
    blocking: checked('setup-board205-blocking-toggle'),
    readyOnly: checked('setup-board205-ready-only'),
    inProgressOnly: checked('setup-board205-in-progress-only'),
    statusReady: checked('setup-board205-status-ready'),
    statusScheduled: checked('setup-board205-status-scheduled'),
    statusComplete: checked('setup-board205-status-complete'),
    timeOp: value('setup-board205-time-op'),
    time: value('setup-board205-time-filter'),
    crewOp: value('setup-board205-crew-op'),
    crew: value('setup-board205-crew-filter'),
    effort: value('setup-board205-effort-filter'),
    compact: Boolean(setupBoard205State.finderCompact),
    scrollY: Math.max(0, Number(window.scrollY || 0))
  };
}

function board205RestoreFinderState(state) {
  if (!state || typeof state !== 'object') return;

  const setValue = (id, value) => {
    const control = document.getElementById(id);
    if (control == null || value == null) return;
    const text = String(value);
    if (control.tagName === 'SELECT') {
      if ([...control.options].some((option) => option.value === text)) control.value = text;
    } else {
      control.value = text;
    }
  };
  const setChecked = (id, value) => {
    const control = document.getElementById(id);
    if (control && value != null) control.checked = Boolean(value);
  };

  setValue('setup-board205-stage-filter', state.stage);
  board205SyncFinderSceneOptions();
  setValue('setup-board205-scene-filter', state.scene);
  setValue('setup-board205-sort', state.sort);
  setValue('setup-board205-task-search', state.search);
  setChecked('setup-board205-blocking-toggle', state.blocking);
  setChecked('setup-board205-ready-only', state.readyOnly);
  setChecked('setup-board205-in-progress-only', state.inProgressOnly);
  setChecked('setup-board205-status-ready', state.statusReady);
  setChecked('setup-board205-status-scheduled', state.statusScheduled);
  setChecked('setup-board205-status-complete', state.statusComplete);
  setValue('setup-board205-time-op', state.timeOp);
  setValue('setup-board205-time-filter', state.time);
  setValue('setup-board205-crew-op', state.crewOp);
  setValue('setup-board205-crew-filter', state.crew);
  setValue('setup-board205-effort-filter', state.effort);

  setupBoard205State.finderCompact = Boolean(state.compact);
  board205ApplyFinderCompact();

  const blockingLabel = document.getElementById('setup-board205-blocking-toggle')?.closest('label');
  if (blockingLabel) {
    blockingLabel.lastChild.textContent = board205BlockingEnabled() ? ' Blocking ON' : ' Blocking OFF';
  }

  board205RenderQueue();

  const top = Math.max(0, Number(state.scrollY || 0));
  window.requestAnimationFrame(() => window.scrollTo({ top, left: 0, behavior: 'auto' }));
}

function board205ApplyFinderCompact() {
  const filters = document.getElementById('setup-board205-filters');
  const button = document.getElementById('setup-board205-filter-density');
  if (!filters || !button) return;

  const compact = Boolean(setupBoard205State.finderCompact);
  filters.classList.toggle('compact', compact);
  button.textContent = compact ? 'More filters' : 'Compact filters';
  button.setAttribute('aria-expanded', compact ? 'false' : 'true');
}

function board205FinderStatusFamily(task) {
  const status = String(task?.board_status || '').toUpperCase();

  // Readiness is a soft blocker: keep the task in the ordinary candidate
  // population so an operator can decide whether the condition is satisfied.
  if (
    status === 'BLOCKED'
    && task?.readiness_state === 'NOT_READY'
    && task?.prerequisites_complete !== false
  ) {
    return 'READY';
  }

  if (status === 'CATALOG_ONLY') return 'READY';
  if (status === 'READY_TO_SCHEDULE' || status === 'NEEDS_SCHEDULING_AGAIN') return 'READY';
  if (status === 'BLOCKED') return 'BLOCKED';
  if (status === 'WAITING_ON_WORK_ORDER' && task?.linked_work_order_gate) return 'READY';
  if (status === 'WAITING_ON_WORK_ORDER') return 'WAITING';
  if (status === 'SCHEDULED') return 'SCHEDULED';
  if (status === 'COMPLETE') return 'COMPLETE';
  if (status === 'DEFERRED') return 'DEFERRED';
  return 'OTHER';
}

function board205HasHardBlock(task) {
  if (!task) return false;

  // A hard block belongs on the subsequent task whose prerequisite is not
  // complete. The Work Order gate task itself remains visible so the operator
  // can see what is waiting and why.
  return task.prerequisites_complete === false;
}

function board205ReadinessOnly(task) {
  return Boolean(
    task?.readiness_state === 'NOT_READY'
    && !board205HasHardBlock(task)
  );
}

function board205FinderStageRows() {
  const rows = new Map();
  for (const task of setupBoard205State.board.tasks || []) {
    if (task.stage_id == null) continue;
    const id = Number(task.stage_id);
    if (!rows.has(id)) {
      rows.set(id, {
        stage_id: id,
        stage_key: task.stage_key || '',
        stage_name: task.stage_name || `Stage ${id}`
      });
    }
  }
  return [...rows.values()].sort((a, b) => (
    String(a.stage_key || '').localeCompare(
      String(b.stage_key || ''),
      undefined,
      { numeric: true, sensitivity: 'base' }
    )
    || String(a.stage_name || '').localeCompare(
      String(b.stage_name || ''),
      undefined,
      { sensitivity: 'base' }
    )
    || Number(a.stage_id) - Number(b.stage_id)
  ));
}

function board205SyncFinderSceneOptions() {
  const stage = document.getElementById('setup-board205-stage-filter');
  const scene = document.getElementById('setup-board205-scene-filter');
  const sceneLabel = document.getElementById('setup-board205-scene-label');
  if (!stage || !scene) return;

  const previous = scene.value;
  const stageValue = stage.value;
  if (!stageValue || stageValue === 'SITE_WIDE') {
    scene.innerHTML = '<option value="">All scope details</option>';
    scene.value = '';
    scene.disabled = true;
    if (sceneLabel) sceneLabel.hidden = true;
    return;
  }

  const stageId = Number(stageValue);
  const sceneRows = new Map();
  let hasStageLevel = false;

  for (const task of setupBoard205State.board.tasks || []) {
    if (Number(task.stage_id) !== stageId) continue;
    if (task.lor_scene_id == null) {
      hasStageLevel = true;
      continue;
    }
    const id = Number(task.lor_scene_id);
    if (!sceneRows.has(id)) {
      sceneRows.set(id, {
        lor_scene_id: id,
        scene_name: task.scene_name || `Scene ${id}`
      });
    }
  }

  const options = ['<option value="">All scope details</option>'];
  if (hasStageLevel) {
    options.push('<option value="STAGE_ONLY">Stage / Sub-stage level only</option>');
  }
  for (const row of [...sceneRows.values()].sort((a, b) => (
    String(a.scene_name || '').localeCompare(
      String(b.scene_name || ''),
      undefined,
      { numeric: true, sensitivity: 'base' }
    )
    || Number(a.lor_scene_id) - Number(b.lor_scene_id)
  ))) {
    options.push(`<option value="${row.lor_scene_id}">${board205Esc(row.scene_name)}</option>`);
  }

  scene.innerHTML = options.join('');
  const hasUsefulScopeChoice = options.length > 1;
  scene.disabled = !hasUsefulScopeChoice;
  if (sceneLabel) sceneLabel.hidden = !hasUsefulScopeChoice;
  scene.value = [...scene.options].some((option) => option.value === previous) ? previous : '';
}

function board205SyncFinderOptions() {
  const stage = document.getElementById('setup-board205-stage-filter');
  if (!stage) return;

  const previous = stage.value;
  const hasSiteWide = (setupBoard205State.board.tasks || []).some((task) => task.stage_id == null);
  const options = ['<option value="">All Stages / areas</option>'];

  if (hasSiteWide) {
    options.push('<option value="SITE_WIDE">Site-wide / Infrastructure</option>');
  }
  for (const row of board205FinderStageRows()) {
    const name = row.stage_name ? ` — ${row.stage_name}` : '';
    options.push(
      `<option value="${row.stage_id}">Stage ${board205Esc(row.stage_key || '—')}${board205Esc(name)}</option>`
    );
  }

  stage.innerHTML = options.join('');
  stage.value = [...stage.options].some((option) => option.value === previous) ? previous : '';
  board205SyncFinderSceneOptions();
}

function board205FinderSelectedStatuses() {
  const ids = {
    READY: 'setup-board205-status-ready',
    SCHEDULED: 'setup-board205-status-scheduled',
    COMPLETE: 'setup-board205-status-complete'
  };
  return new Set(
    Object.entries(ids)
      .filter(([, id]) => document.getElementById(id)?.checked)
      .map(([status]) => status)
  );
}

function board205FinderCompare(a, b, mode) {
  const reusablePlanning = board205HistoricalReviewMode() && Boolean(setupBoard205State.board.catalog_overlay);
  const stageFilter = document.getElementById('setup-board205-stage-filter')?.value || '';
  const taskIdentity = (task) => Number(task.setup_task_id ?? task.setup_session_task_id ?? 0);
  const baselineOrder = (task) => {
    const value = reusablePlanning
      ? task.baseline_plan_order
      : (task.planned_order ?? task.baseline_plan_order);
    return value == null ? 999999 : Number(value);
  };
  const stepOrder = (task) => {
    const useReusableStepOrder = Boolean(stageFilter) && task.task_origin === 'REUSABLE';
    const value = useReusableStepOrder
      ? (task.display_order ?? task.baseline_plan_order ?? task.planned_order)
      : (task.planned_order ?? task.baseline_plan_order ?? task.display_order);
    return value == null ? 999999 : Number(value);
  };
  const textCompare = (left, right) => String(left || '').localeCompare(
    String(right || ''),
    undefined,
    { numeric: true, sensitivity: 'base' }
  );
  const scopeCompare = (left, right) => {
    const leftScene = left.lor_scene_id == null ? 0 : 1;
    const rightScene = right.lor_scene_id == null ? 0 : 1;
    return leftScene - rightScene
      || textCompare(left.scene_name, right.scene_name);
  };

  if (mode === 'STAGE') {
    // Real Stage work sorts first in Stage-number order. Site-wide /
    // Infrastructure has no Stage key and belongs after the numbered Stages,
    // not before Stage 00.
    const aSiteWide = a.stage_id == null ? 1 : 0;
    const bSiteWide = b.stage_id == null ? 1 : 0;
    if (aSiteWide !== bSiteWide) return aSiteWide - bSiteWide;

    const aSceneLevel = a.lor_scene_id == null ? 0 : 1;
    const bSceneLevel = b.lor_scene_id == null ? 0 : 1;

    return textCompare(a.stage_key, b.stage_key)
      || textCompare(a.stage_name, b.stage_name)
      || aSceneLevel - bSceneLevel
      || textCompare(a.scene_name, b.scene_name)
      || baselineOrder(a) - baselineOrder(b)
      || taskIdentity(a) - taskIdentity(b);
  }
  if (mode === 'NAME') {
    return textCompare(a.task_name, b.task_name)
      || textCompare(a.stage_key, b.stage_key)
      || taskIdentity(a) - taskIdentity(b);
  }
  if (mode === 'STATUS') {
    const rank = { READY: 1, BLOCKED: 2, WAITING: 3, SCHEDULED: 4, DEFERRED: 5, COMPLETE: 6, OTHER: 9 };
    return (rank[board205FinderStatusFamily(a)] || 9) - (rank[board205FinderStatusFamily(b)] || 9)
      || textCompare(a.stage_key, b.stage_key)
      || baselineOrder(a) - baselineOrder(b)
      || taskIdentity(a) - taskIdentity(b);
  }
  if (mode === 'DURATION') {
    const ad = a.expected_duration_minutes == null ? 999999 : Number(a.expected_duration_minutes);
    const bd = b.expected_duration_minutes == null ? 999999 : Number(b.expected_duration_minutes);
    return ad - bd
      || baselineOrder(a) - baselineOrder(b)
      || taskIdentity(a) - taskIdentity(b);
  }
  if (mode === 'CREW') {
    const ac = a.normal_crew_min == null ? 999999 : Number(a.normal_crew_min);
    const bc = b.normal_crew_min == null ? 999999 : Number(b.normal_crew_min);
    return ac - bc
      || baselineOrder(a) - baselineOrder(b)
      || taskIdentity(a) - taskIdentity(b);
  }

  if (stageFilter) {
    return scopeCompare(a, b)
      || stepOrder(a) - stepOrder(b)
      || baselineOrder(a) - baselineOrder(b)
      || taskIdentity(a) - taskIdentity(b);
  }

  return stepOrder(a) - stepOrder(b)
    || baselineOrder(a) - baselineOrder(b)
    || textCompare(a.stage_key, b.stage_key)
    || taskIdentity(a) - taskIdentity(b);
}

function board205BlockerDetails(task, deps) {
  const details = [];
  const incomplete = (deps || []).filter((dep) => !dep.prerequisite_complete);

  if (incomplete.length) {
    details.push({
      label: 'Hard predecessor',
      text: `Complete first: ${incomplete.map((dep) => dep.prerequisite_task_name).join('; ')}`
    });
  }
  if (
    task?.linked_work_order_gate
    && task.linked_work_order_id
    && !task.linked_work_order_completed_at
  ) {
    details.push({
      label: 'Work Order gate',
      text: `WO ${task.linked_work_order_id} is open · clear when that Work Order is completed.`
    });
  }
  return details;
}

function board205CurrentReusableScope(task) {
  if (!task) return { stage_id: null, lor_scene_id: null, scene_name: null };
  const scope = (typeof setupNextState !== 'undefined' && setupNextState.taskScopes)
    ? setupNextState.taskScopes.get(Number(task.setup_task_id))
    : null;
  return {
    stage_id: scope?.stage_id ?? task.stage_id ?? null,
    lor_scene_id: scope?.lor_scene_id ?? task.lor_scene_id ?? null,
    scene_name: scope?.scene_name ?? task.scene_name ?? null
  };
}

function board205DefaultReadinessState(readinessNote) {
  return String(readinessNote || '').trim() ? 'NOT_READY' : 'READY';
}

function board205CatalogDependencyRows(task) {
  return (task?.dependencies || []).map((dep, index) => ({
    setup_session_task_id: null,
    prerequisite_setup_session_task_id: null,
    dependency_origin: 'REUSABLE_CURRENT',
    dependency_note: dep.dependency_note || null,
    sort_order: Number(dep.sort_order ?? ((index + 1) * 10)),
    prerequisite_task_name: dep.task_name || `Task ${dep.setup_task_id}`,
    prerequisite_task_origin: 'REUSABLE',
    prerequisite_execution_status: null,
    prerequisite_work_order_id: null,
    prerequisite_work_order_completed_at: null,
    // Before an annual Session exists there is no completed annual predecessor.
    // Reusable prerequisites therefore begin as hard blockers.
    prerequisite_complete: false,
    prerequisite_setup_task_id: dep.setup_task_id
  }));
}

function board205ApplyHistoricalCatalogOverlay() {
  const board = setupBoard205State.board || {};
  if (String(board.session?.session_status || '').toUpperCase() !== 'HISTORICAL_VERIFICATION') return;

  const annualByReusableId = new Map(
    (board.tasks || [])
      .filter((task) => task.setup_task_id != null && task.task_origin === 'REUSABLE')
      .map((task) => [Number(task.setup_task_id), task])
  );
  const currentTasks = (appState.tasks || []).filter((task) => Boolean(task.active_flag)).filter(task => !task.qc_check_flag);
  const merged = [];
  const mergedDependencies = [];

  for (const current of currentTasks) {
    const reusableId = Number(current.setup_task_id);
    const annual = annualByReusableId.get(reusableId) || null;
    const scope = board205CurrentReusableScope(current);
    const stage = (appState.stages || []).find((row) => Number(row.stage_id) === Number(scope.stage_id));
    const annualName = annual?.task_name || null;
    const currentDependencies = board205CatalogDependencyRows(current);
    const hasHardPrerequisite = currentDependencies.length > 0;

    const row = {
      ...(annual || {}),
      setup_session_task_id: annual?.setup_session_task_id ?? null,
      setup_task_id: reusableId,
      task_origin: 'REUSABLE',
      catalog_only: !annual,
      annual_present: Boolean(annual),
      annual_snapshot_task_name: annualName,
      task_name: current.task_name,
      task_action_type: current.task_action_type || annual?.task_action_type || 'WORK',
      display_order: current.display_order ?? annual?.display_order ?? null,
      baseline_plan_order: current.baseline_plan_order ?? annual?.baseline_plan_order ?? null,
      stage_id: scope.stage_id,
      stage_key: stage?.stage_key ?? current.stage_key ?? annual?.stage_key ?? null,
      stage_name: stage?.stage_name ?? current.stage_name ?? annual?.stage_name ?? null,
      lor_scene_id: scope.lor_scene_id,
      scene_name: scope.scene_name,
      normal_crew_min: current.normal_crew_min,
      normal_crew_max: current.normal_crew_max,
      expected_duration_minutes: current.expected_duration_minutes,
      effort_level: current.effort_level ?? annual?.effort_level ?? null,
      completion_point: current.completion_point,
      readiness_note: current.readiness_note,
      readiness_state: board205DefaultReadinessState(current.readiness_note),
      weather_note: current.weather_note,
      reusable_notes: current.reusable_notes,
      reusable_active_flag: true,
      // The Scheduling Board query joins the current reusable Catalog row and
      // therefore carries authoritative audit fields from this request.
      // Historical Catalog overlay data in appState.tasks can be older than a
      // just-completed governed write, so never replace fresh board audit data
      // with that page-level cache.
      reusable_created_at: annual?.reusable_created_at ?? current.reusable_created_at,
      reusable_created_by: annual?.reusable_created_by ?? current.reusable_created_by,
      reusable_created_by_person_id: annual?.reusable_created_by_person_id ?? current.reusable_created_by_person_id,
      reusable_created_by_display: annual?.reusable_created_by_display ?? current.reusable_created_by_display,
      reusable_updated_at: annual?.reusable_updated_at ?? current.reusable_updated_at,
      reusable_updated_by: annual?.reusable_updated_by ?? current.reusable_updated_by,
      reusable_updated_by_person_id: annual?.reusable_updated_by_person_id ?? current.reusable_updated_by_person_id,
      reusable_updated_by_display: annual?.reusable_updated_by_display ?? current.reusable_updated_by_display,
      catalog_dependencies: currentDependencies,
      prerequisites_complete: !hasHardPrerequisite,
      // Historical Verification is being used as a safe shell to review the
      // current reusable Catalog before 2026 exists. Start from a fresh-season
      // baseline: 2025 completion does not satisfy future prerequisites.
      board_status: hasHardPrerequisite ? 'BLOCKED' : 'CATALOG_ONLY',
      effective_complete: annual?.effective_complete || false,
      progress_entries: annual?.progress_entries || 0,
      percent_complete: annual?.percent_complete || 0
    };
    merged.push(row);
  }

  board.historical_annual_task_count = (board.tasks || []).length;
  board.tasks = merged;
  board.dependencies = [];
  board.catalog_overlay = true;
}

function board205TaskCard(task) {
  const historicalReview = board205HistoricalReviewMode();
  const catalogReview = historicalReview
    && Boolean(setupBoard205State.board.catalog_overlay)
    && task.task_origin === 'REUSABLE';
  const deps = catalogReview
    ? (task.catalog_dependencies || [])
    : board205TaskDependencies(task.setup_session_task_id);
  const isGate = task.task_action_type === 'GATE';
  const canManage = Boolean(appState.access?.can_manage_setup);
  const canSchedule = canManage
    && !historicalReview
    && !task.effective_complete
    && !isGate
    && task.board_status !== 'DEFERRED';
  const hardBlocked = board205HasHardBlock(task);
  const readinessOnly = board205ReadinessOnly(task);
  const seasonOnly = task.task_origin === 'SEASON_ONLY';
  const depText = deps.length
    ? deps.map((dep) => catalogReview
      ? dep.prerequisite_task_name
      : `${dep.prerequisite_complete ? '✓' : '○'} ${dep.prerequisite_task_name}`
    ).join('; ')
    : (catalogReview ? 'No reusable prerequisite' : 'No annual prerequisite');
  const blockerDetails = board205BlockerDetails(task, deps);

  return `
    <article class="setup-board205-task-card ${task.requires_display_material ? 'setup-material-task' : ''}"
      data-session-task-id="${task.setup_session_task_id ?? ''}"
      data-reusable-task-id="${task.setup_task_id ?? ''}"
      draggable="${canSchedule ? 'true' : 'false'}">

      ${board205ContinuationScheduled(task) ? '<div class="setup-board205-meta" style="font-weight:800">CONTINUATION ALREADY SCHEDULED — annual task unfinished</div>' : ''}
      <div class="setup-board205-task-title">
        <span>Task ${board205Esc(task.setup_task_id ?? 'annual-only')} · ${board205Esc(task.task_name)}</span>
        ${!catalogReview && seasonOnly ? '<span class="setup-board205-badge season-only">THIS SEASON ONLY</span>' : ''}
        ${isGate ? '<span class="setup-board205-badge gate-badge">GATE</span>' : ''}
        <span class="setup-board205-badge ${board205StatusBadgeClass(task, catalogReview, hardBlocked, readinessOnly)}">${board205Esc(
          catalogReview
            ? hardBlocked
              ? 'HARD BLOCKED'
              : readinessOnly
                ? 'NOT READY'
                : 'CURRENT CATALOG'
            : board205NeedsContinuation(task) ? board205ReschedulingLabel(task) : (task.board_status === 'READY_TO_SCHEDULE' && board205NeedsInlinePlanning(task) ? 'PLANNING INFO NEEDED' : board205StatusLabel(task.board_status))
        )}</span>
        <span class="setup-board205-badge effort-${board205Esc(String(task.effort_level || 'unknown').toLowerCase())}">${board205Esc(board205Effort(task))}</span>
        ${board205WorkOrderBadge(task)}
      </div>
      <div class="setup-board205-meta">${board205Esc(board205Scope(task))}</div>
      <div class="setup-board205-meta"><strong>Min crew:</strong> ${board205Esc(task.normal_crew_min ?? 'TBD')} · <strong>Expected:</strong> ${board205Esc(board205Duration(task.expected_duration_minutes))}</div>
      ${task.reusable_notes ? `<div class="setup-board205-meta setup-board205-reusable-notes"><strong>Reusable notes:</strong> ${board205Esc(task.reusable_notes)}</div>` : ''}
      ${canManage && task.task_origin === 'REUSABLE' ? `<div class="setup-board205-meta setup-board205-audit"><strong>Audit:</strong> ${board205Esc(board205AuditLine(task))}</div>` : ''}
      <div class="setup-board205-meta"><strong>Hard predecessor(s):</strong> ${board205Esc(depText)}</div>
      ${task.readiness_note ? `<div class="setup-board205-readiness ${task.readiness_state === 'NOT_READY' ? 'not-ready' : 'ready'}"><strong>Readiness:</strong> ${board205Esc(task.readiness_note)} · <strong>${board205Esc(task.readiness_state || 'READY')}</strong></div>` : ''}
      ${blockerDetails.map((detail) => `<div class="setup-board205-warning setup-board205-blocker-detail"><strong>${board205Esc(detail.label)}:</strong> ${board205Esc(detail.text)}</div>`).join('')}
      <div class="setup-board205-card-actions">
        ${canSchedule ? '<button type="button" class="small setup-board205-schedule-task">Schedule…</button>' : ''}
        ${canManage && !historicalReview && !task.catalog_only && task.readiness_note && !task.progress_entries && !task.effective_complete ? `<button type="button" class="small secondary setup-board205-toggle-readiness">${task.readiness_state === 'NOT_READY' ? 'Mark Ready' : 'Mark Not Ready'}</button>` : ''}
        ${canManage && !historicalReview && !task.catalog_only && !task.progress_entries && !task.effective_complete ? '<button type="button" class="small secondary setup-board205-edit-annual-hold">Annual readiness…</button>' : ''}
        ${canManage && historicalReview && task.task_origin === 'REUSABLE' ? '<button type="button" class="small setup-board205-edit-planning-info">Edit Planning Info</button>' : ''}
        ${canManage && !historicalReview && !task.catalog_only && !task.progress_entries && !task.effective_complete ? '<button type="button" class="small secondary setup-board205-edit-planning-info">Edit Planning Info</button>' : ''}
        ${canManage && !historicalReview && seasonOnly ? '<button type="button" class="small secondary setup-board205-edit-season-task">Edit season task</button>' : ''}
      </div>
      ${board205ProgressGauge(task)}
    </article>`;
}


// #205: A reported historical assignment is not proof the annual task is done.
// Continuations without an active, unworked assignment need manager attention.
function board205NeedsContinuation(task) {
  return task?.execution_status === 'IN_PROGRESS'
    && !task.effective_complete
    && Number(task.future_assignment_count || 0) === 0;
}
function board205ContinuationScheduled(task) {
  return task?.execution_status === 'IN_PROGRESS'
    && !task.effective_complete
    && Number(task.future_assignment_count || 0) > 0;
}

function board205QueueTasks() {
  const search = (document.getElementById('setup-board205-task-search')?.value || '').trim().toLowerCase();
  const stageValue = document.getElementById('setup-board205-stage-filter')?.value || '';
  const sceneValue = document.getElementById('setup-board205-scene-filter')?.value || '';
  const sortMode = document.getElementById('setup-board205-sort')?.value || 'PLAN';
  const hoursValue = Number(document.getElementById('setup-board205-time-filter')?.value || 0);
  const minutesValue = hoursValue > 0 ? hoursValue * 60 : null;
  const timeOp = document.getElementById('setup-board205-time-op')?.value || 'LTE';
  const crewValue = Number(document.getElementById('setup-board205-crew-filter')?.value || 0);
  const crewOp = document.getElementById('setup-board205-crew-op')?.value || 'LTE';
  const effort = document.getElementById('setup-board205-effort-filter')?.value || '';
  const readyOnly = board205ReadyOnlyEnabled();
  const statuses = board205FinderSelectedStatuses();
  const inProgressOnly = false; // Redundant quick filter removed; annual continuations sort first.

  return [...(setupBoard205State.board.tasks || [])]
    .filter((task) => {
      const family = board205FinderStatusFamily(task);
      const hardBlocked = board205HasHardBlock(task);
      // A past assignment awaiting its report belongs in Perform Work, not
      // the ready backlog. Hard-blocker visibility must not reintroduce it.
      if ((Number(task.unworked_assignment_count || 0) > 0
          || Number(task.future_assignment_count || 0) > 0)
          && !board205NeedsContinuation(task)
          && !statuses.has('SCHEDULED')) return false;

      // Blocking ON hides only tasks whose hard prerequisite is incomplete.
      // A Work Order gate task itself remains visible; downstream tasks are
      // blocked through their prerequisite edge. Readiness remains soft/visible.
      if (board205BlockingEnabled() && hardBlocked) return false;

      // Readiness remains a soft blocker. Ready only changes finder visibility
      // only; it does not rewrite readiness state or make readiness a hard gate.
      if (readyOnly && task.readiness_state === 'NOT_READY') return false;

      // Normal status filtering preserves the existing finder population.
      // With Blocking OFF, hard-blocked work is still included automatically.
      // The quick filter finds unfinished work even when its continuation is
      // already scheduled. Keep the explicit blocking/readiness filters above.
      if (inProgressOnly) {
        if (task.execution_status !== 'IN_PROGRESS') return false;
      } else if (!hardBlocked && !statuses.has(family)) return false;

      if (stageValue === 'SITE_WIDE') {
        if (task.stage_id != null) return false;
      } else if (stageValue && Number(task.stage_id) !== Number(stageValue)) {
        return false;
      }

      if (sceneValue === 'STAGE_ONLY') {
        if (task.lor_scene_id != null) return false;
      } else if (sceneValue && Number(task.lor_scene_id) !== Number(sceneValue)) {
        return false;
      }

      if (search) {
        // "Task" means task name. Keep this finder literal and predictable:
        // typing "locate" returns annual tasks whose task_name contains locate,
        // regardless of blocker/status. Stage/Scene/etc. have their own filters.
        const taskName = String(task.task_name || '').toLowerCase();
        if (!taskName.includes(search)) return false;
      }

      if (minutesValue != null) {
        if (task.expected_duration_minutes == null) return false;
        const duration = Number(task.expected_duration_minutes);
        if (timeOp === 'GTE' ? duration < minutesValue : duration > minutesValue) return false;
      }

      if (crewValue > 0) {
        if (task.normal_crew_min == null) return false;
        const crewMin = Number(task.normal_crew_min);
        if (crewOp === 'GTE' ? crewMin < crewValue : crewMin > crewValue) return false;
      }

      if (effort && String(task.effort_level || '').toUpperCase() !== effort) return false;
      return true;
    })
    .sort((a, b) => {
      const priority = Number(board205NeedsContinuation(b)) - Number(board205NeedsContinuation(a));
      return priority || board205FinderCompare(a, b, sortMode);
    });
}

function board205SchedulableTasksForReport() {
  return [...(setupBoard205State.board.tasks || [])]
    .filter((task) => (
      !task.catalog_only
      && !task.effective_complete
      && String(task.task_action_type || '').toUpperCase() !== 'GATE'
      && !board205HasHardBlock(task)
      && board205FinderStatusFamily(task) === 'READY'
      && Number(task.future_assignment_count || 0) === 0
      && (Number(task.unworked_assignment_count || 0) === 0 || board205NeedsContinuation(task))
    ))
    .sort((a, b) => board205FinderCompare(a, b, 'STAGE'));
}

function board205SchedulableReportScope(task) {
  return board205Scope(task) || 'Site-wide / Infrastructure';
}

function board205SchedulableReportTask(task) {
  const continuation = String(task.board_status || '').toUpperCase() === 'NEEDS_SCHEDULING_AGAIN'
    ? '<span class="setup-board205-report-badge">Needs Scheduling Again</span>'
    : '';
  const readiness = task.readiness_state === 'NOT_READY'
    ? `<div class="setup-board205-report-readiness"><strong>NOT READY:</strong> ${board205Esc(task.readiness_note || 'annual readiness condition')}</div>`
    : '';
  return `
    <article class="setup-board205-report-task">
      <div class="setup-board205-report-task-title"><strong>${board205Esc(task.task_name || 'Unnamed task')}</strong>${continuation}</div>
      <div>Min crew: ${board205Esc(task.normal_crew_min ?? 'TBD')} · Expected: ${board205Esc(board205Duration(task.expected_duration_minutes))} · Effort: ${board205Esc(board205Effort(task))}</div>
      ${readiness}
    </article>`;
}

function board205PrintSchedulableTasks() {
  if (board205HistoricalReviewMode()) return;
  const tasks = board205SchedulableTasksForReport();
  if (!tasks.length) {
    window.alert('No currently schedulable tasks are available with hard blockers excluded.');
    return;
  }

  document.getElementById('setup-board205-schedulable-print-sheet')?.remove();
  const sheet = document.createElement('section');
  sheet.id = 'setup-board205-schedulable-print-sheet';

  let priorScope = null;
  const rows = [];
  for (const task of tasks) {
    const scope = board205SchedulableReportScope(task);
    if (scope !== priorScope) {
      rows.push(`<h2 class="setup-board205-report-scope">${board205Esc(scope)}</h2>`);
      priorScope = scope;
    }
    rows.push(board205SchedulableReportTask(task));
  }

  sheet.innerHTML = `
    <header class="setup-board205-report-header">
      <div>
        <div class="eyebrow">Setup Planning</div>
        <h1>Schedulable Tasks</h1>
      </div>
      <div><strong>${board205Esc(tasks.length)}</strong> task${tasks.length === 1 ? '' : 's'}</div>
    </header>
    <p class="setup-board205-report-rule">Hard prerequisite blockers excluded · already-scheduled work excluded · NOT READY conditions shown for Manager judgment · Stage / Scene order.</p>
    <div class="setup-board205-report-list">${rows.join('')}</div>
  `;

  document.body.appendChild(sheet);
  document.body.classList.add('setup-print-schedulable-tasks');

  const cleanup = () => {
    document.body.classList.remove('setup-print-schedulable-tasks');
    document.getElementById('setup-board205-schedulable-print-sheet')?.remove();
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
}


function board205RenderQueue() {
  const target = document.getElementById('setup-board205-queue');
  if (!target) return;
  const tasks = board205QueueTasks();
  const summary = document.getElementById('setup-board205-finder-summary');
  const search = (document.getElementById('setup-board205-task-search')?.value || '').trim();
  if (summary) {
    const noun = board205HistoricalReviewMode() ? 'current reusable tasks' : 'annual tasks';
    summary.textContent = `${tasks.length} of ${(setupBoard205State.board.tasks || []).length} ${noun}`
      + ` · Blocking ${board205BlockingEnabled() ? 'ON' : 'OFF'}`
      + (board205ReadyOnlyEnabled() ? ' · Ready only' : ' · soft readiness shown')
      + (document.getElementById('setup-board205-in-progress-only')?.checked
        ? ' · In Progress only (including scheduled continuations)'
        : (search ? ' · task-name search keeps status filters' : ''))
      + (!board205BlockingEnabled()
        ? ' · hard-blocked work included'
        : ' · hard blockers hidden');
  }
  target.innerHTML = tasks.length
    ? tasks.map(board205TaskCard).join('')
    : `<div class="setup-board205-empty">No ${board205HistoricalReviewMode() ? 'current reusable' : 'annual'} tasks match the selected filters.</div>`;

  target.querySelectorAll('.setup-board205-task-card').forEach((card) => {
    const sessionTaskId = Number(card.dataset.sessionTaskId || 0);
    const reusableTaskId = Number(card.dataset.reusableTaskId || 0);
    const task = sessionTaskId
      ? board205Task(sessionTaskId)
      : (setupBoard205State.board.tasks || []).find(
          (row) => Number(row.setup_task_id) === reusableTaskId && row.catalog_only
        );
    const taskId = sessionTaskId;
    card.addEventListener('dragstart', (event) => {
      if (!task || !taskId || task.task_action_type === 'GATE') return;
      board205CollapseScheduledSearchResults();
      setupBoard205State.dragged = { kind: 'task', id: taskId };
      if (!event.dataTransfer) return;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', JSON.stringify(setupBoard205State.dragged));
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      setupBoard205State.dragged = null;
      board205StopAutoScroll();
      document.querySelectorAll('.dragging,.drop-target').forEach((item) => item.classList.remove('dragging', 'drop-target'));
    });
    card.querySelector('.setup-board205-schedule-task')?.addEventListener('click', () => {
      board205OpenScheduleDialog({ kind: 'task', id: taskId });
    });
    card.querySelector('.setup-board205-toggle-readiness')?.addEventListener('click', () => {
      board205SetReadiness(task);
    });
    card.querySelector('.setup-board205-edit-annual-hold')?.addEventListener('click', () => {
      board205OpenAnnualHoldDialog(task);
    });
    card.querySelector('.setup-board205-edit-planning-info')?.addEventListener('click', () => {
      board205OpenPlanningInfoDialog(taskId || null, reusableTaskId || null);
    });
    card.querySelector('.setup-board205-edit-season-task')?.addEventListener('click', () => {
      board205OpenSeasonTaskDialog(taskId);
    });
  });
}


function board205ShowReportedTaskCards() {
  return Boolean(document.getElementById('setup-board205-show-reported-tasks')?.checked);
}

function board205ActiveAssignmentsFor(dayId, shift, crewId) {
  const rows = board205AssignmentsFor(dayId, shift, crewId);
  return board205ShowReportedTaskCards() ? rows : rows.filter(item => !nextAssignmentInactive(item, board205Task(item.setup_session_task_id)));
}

function board205AssignmentsFor(dayId, shift, crewId) {
  return (setupBoard205State.board.assignments || [])
    .filter((item) => (
      Number(item.setup_work_day_id) === Number(dayId)
      && item.shift_code === shift
      && Number(item.setup_work_day_crew_id) === Number(crewId)
    ))
    .sort((a, b) => (
      Number(a.sort_order) - Number(b.sort_order)
      || Number(a.setup_work_day_task_id) - Number(b.setup_work_day_task_id)
    ));
}



function board205AssignmentCard(item) {
  const task = board205Task(item.setup_session_task_id) || item;
  const crew = board205CrewRow(item.setup_work_day_crew_id);
  const canManage = Boolean(appState.access?.can_manage_setup);
  const locked = Boolean(item.historical_locked);
  // Historical assignment status describes that day's work, not current annual progress.
  // Never show IN PROGRESS on a locked past assignment: it looks like active shift work.
  const status = nextAnnualTaskComplete(task) ? 'COMPLETE' : nextAssignmentReported(item)
    ? nextAssignmentReportedLabel(item)
    : nextAssignmentLate(item, item.work_date, task) ? nextAssignmentReviewLabel(task) : nextSetupAssignmentStatus(task);
  const planned = board205AssignmentPlannedCrew(item);
  const minCrew = task.normal_crew_min == null ? null : Number(task.normal_crew_min);
  const plannedLabor = board205LaborHoursText(planned, task.expected_duration_minutes);
  const understaffed = planned != null && minCrew != null && planned < minCrew;
  const shortBy = understaffed ? minCrew - planned : 0;
  const heavyWarning = board205HeavyWarning(item);
  const needsCaptain = !locked && crew?.captain_person_id == null;
  const assignmentDay = (setupBoard205State.board.work_days || []).find(
    (day) => Number(day.setup_work_day_id) === Number(item.setup_work_day_id));
  const missingActualReport = nextAssignmentLate(item, assignmentDay?.work_date, task);

  return `
    <article class="setup-board205-assignment ${task.requires_display_material ? 'setup-material-task' : ''} ${locked ? 'locked' : ''} ${understaffed ? 'short-crew' : ''}"
      data-assignment-id="${item.setup_work_day_task_id}"
      draggable="${canManage && !locked ? 'true' : 'false'}"
      tabindex="${canManage && !locked ? '0' : '-1'}"
      aria-label="${board205Esc(item.task_name)}${locked ? ' — historical actual locked, cannot move' : ' — click to select, Ctrl or Shift click for multi-select'}">
      ${locked ? '<div class="setup-board205-meta" style="font-weight:700">Historical assignment — work reported; locked</div>' : ''}
      ${locked && board205NeedsContinuation(task) ? '<div class="setup-board205-warning" style="font-weight:800">ANNUAL TASK UNFINISHED — NEEDS RESCHEDULING</div>' : ''}
      ${locked && board205ContinuationScheduled(task) ? '<div class="setup-board205-meta" style="font-weight:800">Annual task unfinished — continuation scheduled elsewhere</div>' : ''}
      <div class="setup-board205-task-title">
        <span>${board205Esc(nextPerformTaskNumberLabel(task))} · ${board205Esc(item.task_name)}</span>
        <span class="setup-board205-badge setup-work-status" data-work-status="${board205Esc(status)}">${board205Esc(status.replaceAll('_', ' '))}</span>
        ${task.task_origin === 'SEASON_ONLY' ? '<span class="setup-board205-badge season-only">THIS SEASON ONLY</span>' : ''}
        <span class="setup-board205-badge effort-${board205Esc(String(task.effort_level || 'unknown').toLowerCase())}">${board205Esc(board205Effort(task))}</span>
        ${understaffed ? '<span class="setup-board205-badge short-crew-badge">SHORT CREW</span>' : ''}
        ${board205WorkOrderBadge(task)}
      </div>
      <div class="setup-board205-meta">${board205Esc(board205Scope(item))}</div>
      <div class="setup-board205-meta">Min crew ${board205Esc(minCrew ?? 'TBD')} · ${board205Esc(board205Duration(task.expected_duration_minutes))}</div>
      <div class="setup-board205-meta setup-board205-plan-staffing"><strong>Planned crew:</strong> ${board205Esc(planned ?? 'TBD')} · <strong>Est. labor:</strong> ${board205Esc(plannedLabor)}</div>
      <div class="setup-board205-meta setup-board205-assignment-captain"><strong>Crew Captain:</strong> ${board205Esc(crew?.captain_display_name || 'TBD')}</div>
      ${task.readiness_state === 'NOT_READY' ? `<div class="setup-board205-warning">⚠ Readiness not met: ${board205Esc(task.readiness_note || 'annual readiness condition')}</div>` : ''}
      ${understaffed ? `<div class="setup-board205-warning setup-board205-short-crew-warning"><strong>SHORT CREW</strong> · Planned ${board205Esc(item.shift_code === 'MORNING' ? 'AM' : 'PM')} ${board205Esc(planned)} / minimum ${board205Esc(minCrew)} · short by ${board205Esc(shortBy)}.</div>` : ''}
      ${heavyWarning ? `<div class="setup-board205-warning">⚠ ${board205Esc(heavyWarning)}</div>` : ''}
      ${needsCaptain ? '<div class="setup-board205-warning" style="border:2px solid #9d2424;font-weight:900">NEEDS CAPTAIN — assign before dispatch</div>' : ''}
      ${missingActualReport ? nextScheduleWarning(nextAssignmentReviewLabel(task) + ' · Review this assignment’s date and existing reports before recording work') : ''}
      ${missingActualReport ? '<button type="button" class="small setup-board205-report-missed">Report Work</button>' : ''}

      ${locked ? '<div class="setup-board205-lock">Historical actual — locked</div>' : ''}
      ${canManage && !locked ? `
        <div class="setup-board205-card-actions">
          <button type="button" class="small secondary setup-board205-up">↑</button>
          <button type="button" class="small secondary setup-board205-down">↓</button>
          <button type="button" class="small secondary setup-board205-move">Move…</button>
          ${!task.progress_entries && !task.effective_complete ? '<button type="button" class="small secondary setup-board205-edit-planning-info">Edit Info</button>' : ''}
          <button type="button" class="small secondary setup-board205-remove">Remove</button>
        </div>` : ''}
      ${!locked ? board205ProgressGauge(task) : ''}
    </article>`;
}

function board205Cell(day, shift, crew) {
  const allItems = board205AssignmentsFor(day.setup_work_day_id, shift, crew.setup_work_day_crew_id);
  const items = board205ActiveAssignmentsFor(day.setup_work_day_id, shift, crew.setup_work_day_crew_id);
  const reportedHidden = allItems.length - items.length;
  const showWorkload = items.length > 0;
  const amCapacity = board205AmCapacity(crew.setup_work_day_crew_id);
  const capacityNote = shift === 'MORNING'
    ? board205AmCapacityNote(crew.setup_work_day_crew_id)
    : '';
  const carryoverNote = shift === 'AFTERNOON' && amCapacity.known && amCapacity.carryover > 0
    ? `<div class="setup-board205-carryover">≈ ${board205Esc(board205Duration(amCapacity.carryover))} of AM work carries past lunch into PM.</div>`
    : '';
  return `
    <div class="setup-board205-cell"
      data-day-id="${day.setup_work_day_id}" data-shift="${shift}" data-crew-id="${crew.setup_work_day_crew_id}" data-crew-letter="${board205Esc(crew.crew_code)}">
      ${showWorkload ? board205WorkloadBanner(crew.setup_work_day_crew_id, shift) : ''}
      ${showWorkload ? capacityNote : ''}
      ${showWorkload ? carryoverNote : ''}
      ${items.length ? items.map(board205AssignmentCard).join('') :
        '<div class="setup-board205-cell-empty">' +
          (reportedHidden ? reportedHidden + ' historical assignment' + (reportedHidden === 1 ? '' : 's') +
            ' hidden · use Show completed / reported task cards to review' : 'Drop work here') + '</div>'}
    </div>`;
}



function board205CanRemoveWorkDay(day) {
  if (!day || String(day.day_status || '').toUpperCase() !== 'PLANNED') return false;
  const crews = board205CrewsForDay(day.setup_work_day_id);
  if (crews.length !== 1) return false;
  const crew = crews[0];
  if (
    Number(crew.crew_number) !== 1
    || String(crew.crew_code || '').toUpperCase() !== 'A'
    || crew.captain_person_id != null
  ) {
    return false;
  }
  return !(setupBoard205State.board.assignments || []).some(
    (item) => Number(item.setup_work_day_id) === Number(day.setup_work_day_id)
  );
}


// A past day is historical once its assignments are reported, even at partial progress.
// The annual continuation remains independently schedulable; zero-duration reports count.
function board205CanCollapseDay(day) {
  return Boolean(day.work_date && day.work_date < nextSetupLocalDate()
    && board205DayViewState(day) === 'COMPLETED');
}

function board205Day(day) {
  const dayClass = [
    Number(day.iso_day_of_week) === 6 ? 'saturday' : '',
    Number(day.iso_day_of_week) === 7 ? 'sunday' : '',
    Number(day.setup_day_number) % 2 === 0 ? 'day-band-even' : 'day-band-odd',
    board205DayViewState(day) === 'COMPLETED' ? 'completed-day' : '',
    String(day.day_status || '').toUpperCase() === 'CANCELLED' ? 'cancelled-day' : ''
  ].filter(Boolean).join(' ');
  const dayNote = [day.volunteer_note, day.weather_note, day.notes].filter(Boolean).join(' · ');
  const crews = board205CrewsForDay(day.setup_work_day_id);
  const canManage = Boolean(appState.access?.can_manage_setup);
  const canRemoveDay = canManage && board205CanRemoveWorkDay(day);
  const compactDay = board205CompactDayContext(day);
  const meaningfulCrewIds = new Set(
    crews
      .filter((crew) => (
        crew.captain_person_id != null
        || crew.am_planned_crew_count != null
        || crew.pm_planned_crew_count != null
        || (setupBoard205State.board.assignments || []).some(
          (item) => Number(item.setup_work_day_crew_id) === Number(crew.setup_work_day_crew_id)
        )
      ))
      .map((crew) => Number(crew.setup_work_day_crew_id))
  );
  const printEmptyDay = !dayNote && meaningfulCrewIds.size === 0;
  const dayWorkloads = crews.flatMap((crew) => ['MORNING', 'AFTERNOON'].map((shift) => board205ShiftWorkload(crew.setup_work_day_crew_id, shift))).filter((w) => w.count);
  const pressuredShifts = dayWorkloads.filter((w) => w.overload > 0).length;
  const unknownTasks = dayWorkloads.reduce((n, w) => n + w.unknown, 0);
  const notReadyTasks = dayWorkloads.reduce((n, w) => n + w.notReady, 0);
  // Defined crew rows are not necessarily staffed crews. Show both explicitly.
  const staffedCrewCount = crews.filter((crew) =>
    crew.captain_person_id != null
    && (Number(crew.am_planned_crew_count) >= 1 || Number(crew.pm_planned_crew_count) >= 1)
  ).length;
  const duplicateCaptainShifts = new Set();
  for (const shift of ['MORNING', 'AFTERNOON']) {
    const counts = new Map();
    for (const crew of crews) {
      const id = crew.captain_person_id;
      const size = shift === 'MORNING' ? crew.am_planned_crew_count : crew.pm_planned_crew_count;
      if (id == null || !(Number(size) >= 1)) continue;
      counts.set(Number(id), (counts.get(Number(id)) || 0) + 1);
    }
    for (const [id, count] of counts) if (count > 1) duplicateCaptainShifts.add(shift + ':' + id);
  }
  const collapseEligible = board205CanCollapseDay(day);
  const dayAssignmentCount = board205DayAssignments(day).length;
  const lateCount = board205DayAssignments(day).filter((item) => nextAssignmentLate(item, day.work_date, board205Task(item.setup_session_task_id))).length;
  const reportedPersonHours = (board205DayAssignments(day).reduce((sum, item) => sum + Number(item.actual_person_minutes || 0), 0) / 60).toFixed(1);
  const crewRows = crews.map((crew) => {
    const legacyAll = board205AssignmentsFor(day.setup_work_day_id, 'ALL_DAY', crew.setup_work_day_crew_id);
    const legacy = board205ShowReportedTaskCards()
      ? legacyAll : legacyAll.filter(item => !nextAssignmentInactive(item, board205Task(item.setup_session_task_id)));
    const crewAssignments = (setupBoard205State.board.assignments || []).filter(item =>
      Number(item.setup_work_day_crew_id) === Number(crew.setup_work_day_crew_id));
    const inactiveCount = crewAssignments.filter(item => nextAssignmentInactive(item, board205Task(item.setup_session_task_id))).length;
    const activeCount = crewAssignments.length - inactiveCount;
    if (!board205ShowReportedTaskCards() && activeCount === 0 && inactiveCount > 0) {
      return '<div class="setup-board205-completed-crew-summary">Crew ' +
        board205Esc(crew.crew_code) + ' · ' +
        inactiveCount + ' historical assignment' + (inactiveCount === 1 ? '' : 's') +
        ' hidden. Select Show completed / reported task cards to review history.</div>';
    }
    const printEmptyCrew = !meaningfulCrewIds.has(Number(crew.setup_work_day_crew_id));
    return `
      <div class="setup-board205-crew-row${printEmptyCrew ? ' print-empty-crew' : ''}">
        <div class="setup-board205-crew-label" data-crew-letter="${board205Esc(crew.crew_code)}" data-crew-id="${crew.setup_work_day_crew_id}">
          <div class="setup-board205-crew-title-row">
            <div class="setup-board205-crew-title-context">
              <strong>Crew ${board205Esc(crew.crew_code)} <span class="setup-board205-crew-day-context">· ${board205Esc(compactDay)}</span></strong>
            </div>
            ${canManage ? `<div class="setup-board205-crew-actions"><span class="setup-board205-crew-save-status" role="status" aria-live="polite">Saved automatically</span><button type="button" class="small secondary setup-board205-retry-crew" hidden>Retry failed save</button>${Number(crew.crew_number) > 1 ? '<button type="button" class="small secondary setup-board205-remove-crew">Remove</button>' : ''}</div>` : ''}
          </div>
          <div class="setup-board205-captain-tbd-warning"${crew.captain_person_id == null ? '' : ' hidden'}>${nextScheduleWarning('CAPTAIN TBD — NEEDS CAPTAIN')}</div>
          <label class="setup-board205-crew-captain">Captain
            <select class="setup-board205-crew-captain-select">${board205CaptainOptions(crew.captain_person_id)}</select>
          </label>
          <div class="setup-board205-crew-counts">
            <label>AM Crew w/Captain <input class="setup-board205-crew-am" type="number" min="1" value="${board205Esc(crew.am_planned_crew_count ?? '')}" placeholder="Not staffed" title="Blank = Captain not confirmed in this shift; 1 = Captain alone"></label>
            <label>PM Crew w/Captain <input class="setup-board205-crew-pm" type="number" min="1" value="${board205Esc(crew.pm_planned_crew_count ?? '')}" placeholder="Not staffed" title="Blank = Captain not confirmed in this shift; 1 = Captain alone"></label>
          </div>
        </div>
        ${board205Cell(day, 'MORNING', crew)}
        ${board205Cell(day, 'AFTERNOON', crew)}
      </div>
      ${legacy.length ? `
        <div class="setup-board205-crew-label setup-board205-legacy-label">Crew ${board205Esc(crew.crew_code)} · Legacy All Day</div>
        <div class="setup-board205-legacy-all-day">${legacy.map(board205AssignmentCard).join('')}</div>` : ''}
    `;
  }).join('');

  return `
    <section class="setup-board205-day ${dayClass}${printEmptyDay ? ' print-empty-day' : ''}" data-day-id="${day.setup_work_day_id}" data-day-label="SETUP DAY ${board205Esc(day.setup_day_number)} · ${board205Esc(day.day_of_week)} · ${board205Esc(day.work_date)}">
      <div class="setup-board205-day-collapse-control" style="padding:4px 10px">
        ${collapseEligible ? `<button type="button" class="small secondary setup-board205-toggle-day" aria-expanded="false">▶ SETUP DAY ${board205Esc(day.setup_day_number)} · ${board205Esc(day.work_date)} · ${dayAssignmentCount} historical assignments · ${reportedPersonHours} reported person-hours</button>` : ''}
      </div>
      ${lateCount ? nextScheduleWarning(`${lateCount} PAST ASSIGNMENT${lateCount === 1 ? '' : 'S'} TO REVIEW`) : ''}
      <div class="setup-board205-day-content" ${collapseEligible ? 'hidden' : ''}>
      <div class="setup-board205-day-header">
        <div>
          <strong style="font-size:1.2rem">SETUP DAY ${board205Esc(day.setup_day_number)} · ${board205Esc(day.day_of_week)} · ${board205Esc(day.work_date)}</strong>
          ${Number(day.iso_day_of_week) === 6 ? '<div class="setup-board205-day-note">Saturday · typically stronger volunteer turnout</div>' : ''}
          ${Number(day.iso_day_of_week) === 7 ? '<div class="setup-board205-sunday-warning">Sunday · avoid scheduling unless deliberately needed</div>' : ''}
          ${dayNote ? `<div class="setup-board205-day-note">${board205Esc(dayNote)}</div>` : ''}
        </div>
        <div class="setup-board205-day-actions">
          <span class="setup-board205-badge">${board205Esc(day.day_status)}</span>
          ${canRemoveDay ? '<button type="button" class="small secondary setup-board205-remove-empty-day">Remove Empty Day</button>' : ''}
          ${canManage ? '<button type="button" class="small setup-board205-add-crew">+ Add Crew</button>' : ''}
        </div>
      </div>
      <div role="status" style="border:3px solid ${pressuredShifts || unknownTasks || notReadyTasks ? '#835900' : '#146044'};padding:10px;margin:6px 0;border-radius:8px;font-weight:800;font-size:1.05rem;white-space:pre-line">
        <span class="setup-board205-day-staffing-text">${board205Esc(nextDayStaffingSummary(board205DayAssignments(day), crews, setupBoard205State.board.tasks || []))}</span>${pressuredShifts || unknownTasks || notReadyTasks || duplicateCaptainShifts.size ? '<br>Warnings:' : ''}${pressuredShifts ? ` ${pressuredShifts} shifts exceed typical duration; staffing/continuation needs review` : ''}${unknownTasks ? ` · ${unknownTasks} missing time estimates` : ''}${notReadyTasks ? ` · ${notReadyTasks} tasks not ready` : ''}${duplicateCaptainShifts.size ? ` · ⚠ ${duplicateCaptainShifts.size} DUPLICATE CAPTAIN/SHIFT` : ''}
      </div>
      <div class="setup-board205-table-wrap">
        <div class="setup-board205-grid">
          <div class="setup-board205-grid-head">Crew / Captain / Volunteers</div>
          <div class="setup-board205-grid-head">AM <span class="setup-board205-shift-hint">≈ 9–12</span></div>
          <div class="setup-board205-grid-head">PM <span class="setup-board205-shift-hint">after lunch ≈ 1 PM</span></div>
          ${canManage ? `<div class="setup-board205-new-crew-row" data-day-id="${day.setup_work_day_id}">
            <div class="setup-board205-new-crew-label">+ New Crew</div>
            <div class="setup-board205-new-crew-drop" data-day-id="${day.setup_work_day_id}" data-shift="MORNING" role="button" tabindex="0">Drop here · New AM Crew</div>
            <div class="setup-board205-new-crew-drop" data-day-id="${day.setup_work_day_id}" data-shift="AFTERNOON" role="button" tabindex="0">Drop here · New PM Crew</div>
          </div>` : ''}
          ${crewRows}
        </div>
      </div>
      </div>
    </section>`;
}

// #205: The workday identity and scheduled-task search are one sticky surface.
// A day header nested inside a scrolled/clipped day cannot substitute for the
// always-visible current-day identity in the right-hand scheduling pane.
function board205UpdateStickyDay() {
  const scope = document.getElementById('schedule-view') || document;
  const heading = scope.querySelector('.setup-board205-board-heading');
  const label = document.getElementById('setup-board205-current-day');
  const pane = (document.getElementById('schedule-view') || document).querySelector('.setup-board205-right');
  const days = [...document.querySelectorAll('#setup-board205-days .setup-board205-day[data-day-id]')];
  board205ShowDay(heading,label,pane,days,'No matching Setup Days');
}

function board205ShowDay(heading,label,pane,days,emptyText){
  if (!heading || !label || !pane) return;
  const height = heading.getBoundingClientRect().height;
  pane.style.setProperty('--setup-board205-sticky-heading-height', height + 'px');
  if (!days.length) {
    label.textContent = emptyText;
    return;
  }
  // Changes when the following day reaches the bottom of the shared sticky
  // header. Programmatic search/focus and wheel scrolling use the same rule.
  const threshold = heading.getBoundingClientRect().bottom + 1;
  let active = days[0];
  for (const day of days) {
    if (day.getBoundingClientRect().top <= threshold) active = day;
    else break;
  }
  const value = active.dataset.dayLabel || 'Setup Day · Unknown';
  // Never hide the persistent day identity: the full day header may be
  // partially clipped, may scroll, or may be between two workdays.
  // A disappearing label is not a reliable navigation reference.
  label.hidden = false;
  if (label.textContent !== value) label.textContent = value;
}

let board205StickyDayWindowBound = false;
function board205BindStickyDay() {
  const pane = (document.getElementById('schedule-view') || document).querySelector('.setup-board205-right');
  if (!pane) return;
  if (pane.dataset.stickyDayBound !== 'true') {
    pane.dataset.stickyDayBound = 'true';
    pane.addEventListener('scroll', board205UpdateStickyDay, {passive:true});
  }
  if (!board205StickyDayWindowBound) {
    board205StickyDayWindowBound = true;
    window.addEventListener('resize', board205UpdateStickyDay, {passive:true});
    // Narrow/tablet layouts use document scrolling rather than the pane.
    window.addEventListener('scroll', board205UpdateStickyDay, {passive:true});
  }
  board205UpdateStickyDay();
}

function board205RenderBoard() {
  const target = document.getElementById('setup-board205-days');
  if (!target) return;
  const days = board205VisibleDays();
  target.innerHTML = days.length
    ? days.map(board205Day).join('')
    : '<div class="setup-board205-empty">No work days match the selected Day view filters.</div>';
  board205BindStickyDay();

  target.querySelectorAll('.setup-board205-toggle-day').forEach((button) => {
    button.addEventListener('click', () => {
      const content = button.closest('.setup-board205-day').querySelector('.setup-board205-day-content');
      content.hidden = !content.hidden;
      button.setAttribute('aria-expanded', String(!content.hidden));
      button.textContent = content.hidden ? button.textContent.replace('▼', '▶') : button.textContent.replace('▶', '▼');
    });
  });
  target.querySelectorAll('.setup-board205-cell').forEach((cell) => {
    cell.addEventListener('dragover', (event) => {
      if (!setupBoard205State.dragged) return;
      event.preventDefault();
      cell.classList.add('drop-target');
    });
    cell.addEventListener('dragleave', () => cell.classList.remove('drop-target'));
    cell.addEventListener('drop', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      cell.classList.remove('drop-target');
      await board205DropToCell(
        setupBoard205State.dragged,
        Number(cell.dataset.dayId),
        cell.dataset.shift,
        Number(cell.dataset.crewId),
        null
      );
    });
  });

  // Drop on the workday itself instead of preparing an empty Crew bucket.
  target.querySelectorAll('.setup-board205-new-crew-drop').forEach(zone => {
    zone.addEventListener('dragover', event => {
      if (!setupBoard205State.dragged) return;
      event.preventDefault();
      zone.classList.add('drop-target');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('drop-target'));
    zone.addEventListener('drop', async event => {
      event.preventDefault();
      event.stopPropagation();
      zone.classList.remove('drop-target');
      await board205DropToNewCrew(
        setupBoard205State.dragged, Number(zone.dataset.dayId), zone.dataset.shift
      );
    });
    zone.addEventListener('keydown', async event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (!setupBoard205State.selectedAssignmentIds.size) return;
      event.preventDefault();
      await board205DropToNewCrew(
        {kind: 'assignments', ids: [...setupBoard205State.selectedAssignmentIds]},
        Number(zone.dataset.dayId), zone.dataset.shift
      );
    });
  });

  target.querySelectorAll('.setup-board205-day').forEach((dayNode) => {
    const dayId = Number(dayNode.dataset.dayId);
    dayNode.querySelector('.setup-board205-remove-empty-day')?.addEventListener('click', () => board205RemoveEmptyWorkDay(dayId));
    dayNode.querySelector('.setup-board205-add-crew')?.addEventListener('click', () => board205AddCrew(dayId));
    dayNode.querySelectorAll('.setup-board205-crew-label[data-crew-id]').forEach((crewNode) => {
      const crewId = Number(crewNode.dataset.crewId);
      const autosave = () => { void board205SaveCrew(crewId, crewNode); };
      crewNode.querySelector('.setup-board205-crew-captain-select')?.addEventListener('change', autosave);
      for (const selector of ['.setup-board205-crew-am', '.setup-board205-crew-pm']) {
        const input = crewNode.querySelector(selector);
        // Numeric change normally fires on blur. Ensure an edit is submitted
        // when leaving the field even on browsers with unusual change timing.
        input?.addEventListener('change', autosave);
        input?.addEventListener('blur', () => {
          const state = board205CrewAutosaveState.get(crewId);
          if (!state?.promise) void board205SaveCrew(crewId, crewNode);
        });
      }
      crewNode.querySelector('.setup-board205-retry-crew')?.addEventListener('click', () => {
        void board205SaveCrew(crewId, crewNode);
      });
      crewNode.querySelector('.setup-board205-remove-crew')?.addEventListener('click', () => board205RemoveCrew(crewId));
    });
  });

  target.querySelectorAll('.setup-board205-assignment').forEach((card) => {
    const assignmentId = Number(card.dataset.assignmentId);
    const item = board205Assignment(assignmentId);
    // Route to the existing report form for this exact assignment; no new write path.
    card.querySelector('.setup-board205-report-missed')?.addEventListener('click', async () => {
      try {
        const navigated = await navigateSetupView('perform');
        if (navigated === false) return;
        setupNextState.performCaptainFilter = 'ALL';
        setupNextState.performCaptainFilterTouched = true;
        renderNextExecution();
        const details = document.querySelector(`.next-perform-assignment[data-assignment-id="${assignmentId}"]`);
        if (!details) throw new Error('Assignment is not available in Perform Work. Refresh and try again.');
        details.open = true;
        details.scrollIntoView({ block: 'center' });
        await loadNextTaskExecution(details, true);
      } catch (error) { setAlert(error.message || error, 'error'); }
    });

    // Dragging is a separate gesture; keep Ctrl/Shift selection for clicks.
    card.addEventListener('click', (event) => {
      if (event.target.closest('button,input,select,textarea,a')) return;
      board205SelectAssignmentCard(card, event);
    });
    card.addEventListener('keydown', (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (event.target !== card) return;
      event.preventDefault();
      board205SelectAssignmentCard(card, event);
    });

    card.addEventListener('dragstart', (event) => {
      if (!item || item.historical_locked) {
        event.preventDefault();
        return;
      }
      if (!setupBoard205State.selectedAssignmentIds.has(assignmentId)) {
        setupBoard205State.selectedAssignmentIds.clear();
        setupBoard205State.selectedAssignmentIds.add(assignmentId);
        setupBoard205State.lastSelectedAssignmentId = assignmentId;
        board205UpdateAssignmentSelectionUi();
      }
      board205CollapseScheduledSearchResults();
      const selected = board205SelectedAssignmentItems();
      const selectedIds = selected.map((row) => Number(row.setup_work_day_task_id));
      setupBoard205State.dragged = selectedIds.length > 1
        ? { kind: 'assignments', ids: selectedIds }
        : { kind: 'assignment', id: assignmentId };
      if (!event.dataTransfer) return;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', JSON.stringify(setupBoard205State.dragged));
      document.querySelectorAll('.setup-board205-assignment.selected').forEach((node) => {
        node.classList.add('dragging');
      });
    });
    card.addEventListener('dragover', (event) => {
      if (!setupBoard205State.dragged || item?.historical_locked) return;
      event.preventDefault();
      event.stopPropagation();
      card.classList.add('drop-target');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      card.classList.remove('drop-target');
      if (!item) return;
      const draggedIds = setupBoard205State.dragged?.kind === 'assignments'
        ? setupBoard205State.dragged.ids || []
        : setupBoard205State.dragged?.kind === 'assignment'
          ? [setupBoard205State.dragged.id]
          : [];
      if (draggedIds.some((value) => Number(value) === assignmentId)) return;
      await board205DropToCell(
        setupBoard205State.dragged,
        Number(item.setup_work_day_id),
        item.shift_code === 'ALL_DAY' ? 'MORNING' : item.shift_code,
        Number(item.setup_work_day_crew_id),
        Number(item.sort_order) - 1
      );
    });
    card.addEventListener('dragend', () => {
      setupBoard205State.dragged = null;
      board205StopAutoScroll();
      document.querySelectorAll('.dragging,.drop-target').forEach((node) => node.classList.remove('dragging', 'drop-target'));
    });
    card.querySelector('.setup-board205-up')?.addEventListener('click', () => board205NudgeAssignment(item, -1));
    card.querySelector('.setup-board205-down')?.addEventListener('click', () => board205NudgeAssignment(item, 1));
    card.querySelector('.setup-board205-move')?.addEventListener('click', () => {
      board205OpenScheduleDialog({ kind: 'assignment', id: assignmentId });
    });
    card.querySelector('.setup-board205-edit-planning-info')?.addEventListener('click', () => {
      board205OpenPlanningInfoDialog(item.setup_session_task_id);
    });
    card.querySelector('.setup-board205-remove')?.addEventListener('click', () => board205RemoveAssignment(item));
  });
  board205PruneAssignmentSelection();
  board205UpdateAssignmentSelectionUi();
}

function board205RenderKpis() {
  const target = document.getElementById('setup-board205-kpis');
  if (!target) return;
  const board = setupBoard205State.board;
  const currentAssignments = (board.assignments || []).filter(item => !item.historical_locked);
  let plannedLaborHours = 0;
  let plannedLaborUnknown = 0;
  let knownDurationMinutes = 0;
  let unknownDurationTasks = 0;
  let knownLaborTasks = 0;
  for (const item of currentAssignments) {
    const task = board205Task(item.setup_session_task_id) || item;
    const rawDuration = task.expected_duration_minutes;
    const durationMinutes = rawDuration == null || rawDuration === '' ? NaN : Number(rawDuration);
    // Task elapsed duration does not depend on whether a Captain-led crew exists.
    if (Number.isFinite(durationMinutes) && durationMinutes > 0) knownDurationMinutes += durationMinutes;
    else unknownDurationTasks++;
    const hours = board205LaborHours(
      board205AssignmentPlannedCrew(item), rawDuration
    );
    if (hours == null) plannedLaborUnknown++;
    else {
      knownLaborTasks++;
      plannedLaborHours += hours;
    }
  }
  const formatHours = value => Number.isInteger(value)
    ? String(value) : value.toFixed(1).replace(/[.]0$/, '');
  const durationText = unknownDurationTasks && knownDurationMinutes === 0
    ? 'Task-hours TBD'
    : formatHours(knownDurationMinutes / 60) + ' known task-hours';
  const laborText = plannedLaborUnknown && knownLaborTasks === 0
    ? 'Planned person-hours TBD'
    : formatHours(plannedLaborHours) + (plannedLaborUnknown ? ' known planned person-hours' : ' planned person-hours');
  setup205WireManagementNavigation(target);
  target.innerHTML = setup205DeadlineKpiHtml(board, appState.seasonYear) +
    '<div class="setup205-scheduling-secondary" aria-label="Secondary planning indicators">' +
      '<span>' + (board.tasks || []).filter(t => Number(t.future_assignment_count || 0) > 0).length +
      ' tasks scheduled</span>' +
      '<span>' + board205Esc(durationText) +
        (unknownDurationTasks ? ' · ' + unknownDurationTasks + ' task durations TBD (partial estimate)' : '') + '</span>' +
      '<span>' + board205Esc(laborText) +
        (plannedLaborUnknown ? ' · ' + plannedLaborUnknown + ' crew/estimate TBD (partial estimate)' : '') + '</span>' +
    '</div>';
}

function board205Render() {
  const session = setupBoard205State.board.session;
  const noSession = document.getElementById('setup-board205-no-session');
  const workspace = document.getElementById('setup-board205-workspace');
  const addSeason = document.getElementById('setup-board205-add-season-task');
  const createSession = document.getElementById('setup-board205-create-session');
  const dayForm = document.getElementById('setup-board205-day-form');
  const historicalDayButton = document.getElementById('setup-board205-historical-day');
  const boardPane = document.getElementById('setup-board205-board-pane');
  const historicalNote = document.getElementById('setup-board205-historical-note');
  const finderTitle = document.getElementById('setup-board205-finder-title');
  const historicalReview = Boolean(session) && board205HistoricalReviewMode();
  const canManage = Boolean(appState.access?.can_manage_setup);
  const canAdmin = Boolean(appState.access?.can_admin_setup);

  if (addSeason) {
    addSeason.hidden = !session || historicalReview || !canManage;
    addSeason.disabled = !session || historicalReview || !canManage;
  }
  if (createSession) {
    createSession.textContent = `Create ${appState.seasonYear} Setup Session`;
    createSession.hidden = Boolean(session) || !canAdmin;
    createSession.disabled = Boolean(session) || !canAdmin;
  }
  const canScheduleDays = Boolean(session) && canManage && !historicalReview;
  if (dayForm) {
    dayForm.hidden = !canScheduleDays;
    dayForm.querySelectorAll('input,button,select').forEach((control) => {
      control.disabled = !canScheduleDays;
    });
  }
  if (historicalDayButton) {
    historicalDayButton.hidden = !canScheduleDays;
    historicalDayButton.disabled = !canScheduleDays;
  }
  board205RenderMilestones();
  if (boardPane) boardPane.hidden = historicalReview;
  if (historicalNote) historicalNote.hidden = !historicalReview;
  if (finderTitle) finderTitle.textContent = historicalReview
    ? 'Current Reusable Task Finder — Pre-2026 Planning'
    : 'Needs Scheduling';
  if (workspace) workspace.classList.toggle('finder-only', historicalReview);
  if (setupBoard205State.finderCompact == null) {
    setupBoard205State.finderCompact = true;
  }
  board205ApplyFinderCompact();
  board205SetTabletPane(setupBoard205State.tabletPane);
  const paneNavigation = document.getElementById('setup-board205-pane-navigation');
  if (paneNavigation) paneNavigation.hidden = !session || historicalReview;
  board205RenderKpis();
  if (!session) {
    if (noSession) noSession.hidden = false;
    if (workspace) workspace.hidden = true;
    return;
  }
  if (noSession) noSession.hidden = true;
  if (workspace) workspace.hidden = false;
  board205SyncFinderOptions();
  board205RenderQueue();
  if (!historicalReview) {
    board205RenderWorkDayCalendar();
    board205RenderBoard();
    board205RenderScheduledSearch();
    board205PopulateDialogSelects();
  }
}

// #205: Navigate to a real workday without rebuilding the scheduling route.
function board205FocusWorkDate(workDate) {
  const day = (setupBoard205State.board.work_days || []).find((row) => row.work_date === workDate);
  if (!day) {
    setAlert('The requested Setup workday is not present on this schedule.', 'error');
    return;
  }
  const completed = document.getElementById('setup-board205-show-completed-days');
  const empty = document.getElementById('setup-board205-show-empty-days');
  if (completed) completed.checked = true;
  if (empty) empty.checked = true;
  board205RenderBoard();
  const node = [...document.querySelectorAll('#setup-board205-days .setup-board205-day')]
    .find((element) => Number(element.dataset.dayId) === Number(day.setup_work_day_id));
  if (node) {
    node.scrollIntoView({ block: 'start', behavior: 'auto' });
    node.style.outline = '3px solid #1675a5';
  }
}

// Keep the full API snapshot available to QC. Scheduling gets its own projection;
// historical assignment rows stay in the database, outside current crew workload.
function board205SchedulingOnly(board, sourceQcIds = []) {
  const qcIds = new Set([...sourceQcIds, ...(board.tasks || [])
    .filter(task => task.qc_check_flag).map(task => Number(task.setup_session_task_id))]);
  return {...board,
    tasks: (board.tasks || []).filter(task => !task.qc_check_flag),
    assignments: (board.assignments || []).filter(row => !qcIds.has(Number(row.setup_session_task_id)))
  };
}

async function board205Load() {
  try {
    const payload = await api(`api/setup/scheduling-board?season_year=${encodeURIComponent(appState.seasonYear)}`);
    setupBoard205State.board = payload.board || { session: null, work_days: [], crews: [], captain_candidates: [], work_orders: [], tasks: [], assignments: [], dependencies: [] };
    const sourceQcIds = (setupBoard205State.board.tasks || [])
      .filter(task => task.qc_check_flag).map(task => Number(task.setup_session_task_id));
    board205ApplyHistoricalCatalogOverlay();
    setupBoard205State.board = board205SchedulingOnly(setupBoard205State.board, sourceQcIds);
    // One-shot Perform Work handoff: expose the requested day, then focus it.
    const requestedDate = new URLSearchParams(window.location.search).get('work_date');
    if (requestedDate && /^\\d{4}-\\d{2}-\\d{2}$/.test(requestedDate)) {
      const targetDay = (setupBoard205State.board.work_days || []).find((d) => d.work_date === requestedDate);
      if (targetDay) {
        const completed = document.getElementById('setup-board205-show-completed-days');
        const empty = document.getElementById('setup-board205-show-empty-days');
        if (completed) completed.checked = true;
        if (empty) empty.checked = true;
      }
    }
    board205Render();
    if (requestedDate) {
      const dayNode = [...document.querySelectorAll('#setup-board205-days .setup-board205-day')]
        .find((node) => (setupBoard205State.board.work_days || []).some((d) =>
          String(d.setup_work_day_id) === node.dataset.dayId && d.work_date === requestedDate));
      if (dayNode) dayNode.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  } catch (error) {
    setAlert(error.message || error, 'error');
    const target = document.getElementById('setup-board205-days');
    if (target) target.innerHTML = `<div class="setup-board205-empty">${board205Esc(error.message || error)}</div>`;
  }
}

/* Replace the legacy Plan/Schedule reload target. Existing tab listeners call
   the global function at click time, so this keeps the accepted tab shell. */
loadNextSchedule = board205Load;


/* On tablets, expose the board immediately without making the operator scroll
   through the finder. Desktop keeps both independently scrolling panels. */
function board205SetTabletPane(pane) {
  setupBoard205State.tabletPane = pane === 'tasks' ? 'tasks' : 'board';
  const workspace = document.getElementById('setup-board205-workspace');
  if (workspace) workspace.dataset.tabletPane = setupBoard205State.tabletPane;
  document.querySelectorAll('[data-board205-pane]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.board205Pane === setupBoard205State.tabletPane));
  });
}

function board205RenderMilestones() {
  const target = document.getElementById('setup-board205-milestones');
  if (!target || typeof window.renderSetupAnnualMilestones !== 'function') return;
  window.renderSetupAnnualMilestones(target, Number(appState.seasonYear));
}

function board205OpenHistoricalDayCorrection() {
  if (!appState.access?.can_manage_setup || board205HistoricalReviewMode()) return;
  const dialog = document.getElementById('setup-board205-historical-day-dialog');
  const form = document.getElementById('setup-board205-historical-day-form');
  const date = document.getElementById('setup-board205-historical-day-date');
  const note = document.getElementById('setup-board205-historical-day-note');
  if (!dialog || !form || !date || !note) return;

  form.reset();
  const today = board205TodayDateKey();
  // Calendar arithmetic only: keep the Chicago date literal across DST.
  const maxDate = new Date(today + 'T00:00:00Z');
  maxDate.setUTCDate(maxDate.getUTCDate() - 1);
  const year = maxDate.getUTCFullYear();
  const month = String(maxDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(maxDate.getUTCDate()).padStart(2, '0');
  date.max = `${year}-${month}-${day}`;
  note.value = '';
  dialog.showModal();
}

async function board205SubmitHistoricalDayCorrection(event) {
  event.preventDefault();
  if (!appState.access?.can_manage_setup) return;

  const dialog = document.getElementById('setup-board205-historical-day-dialog');
  const workDate = String(document.getElementById('setup-board205-historical-day-date')?.value || '').trim();
  const note = String(document.getElementById('setup-board205-historical-day-note')?.value || '').trim() || null;
  if (!workDate) return;

  if (workDate >= board205TodayDateKey()) {
    window.alert('Historical correction is only for dates before today. Use + Add Work Days for today or future dates.');
    return;
  }
  if (board205ExistingWorkDayDates().has(workDate)) {
    window.alert('A Setup Work Day already exists for that date.');
    return;
  }

  try {
    setBusy(true);
    const payload = await api(
      'api/setup/scheduling-board/work-days/historical',
      commandOptions('POST', {
        season_year: Number(appState.seasonYear),
        work_date: workDate,
        note
      })
    );
    dialog?.close();
    await board205Load();
    const dayNumber = payload.work_day?.setup_day_number;
    setAlert(
      `Historical Work Day ${workDate} added${dayNumber == null ? '' : ` as Setup Day ${dayNumber}`}.`,
      'ok'
    );
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}


async function board205SetReadiness(task) {
  if (!task || !task.setup_session_task_id || !appState.access?.can_manage_setup) return;
  const ready = task.readiness_state === 'NOT_READY';
  try {
    setBusy(true);
    await api(
      `api/setup/scheduling-board/season-tasks/${task.setup_session_task_id}/readiness`,
      commandOptions('PATCH', { ready })
    );
    await board205Load();
    setAlert(ready ? 'Annual readiness marked Ready.' : 'Annual readiness marked Not Ready.', 'ok');
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}

async function board205RemoveEmptyWorkDay(dayId) {
  const day = (setupBoard205State.board.work_days || []).find(
    (row) => Number(row.setup_work_day_id) === Number(dayId)
  );
  if (!day || !board205CanRemoveWorkDay(day)) return;

  const label = `Setup Day ${day.setup_day_number} · ${day.day_of_week} · ${day.work_date}`;
  const note = window.prompt(
    `Remove ${label}?\n\nOnly an empty Planned day can be removed: one Crew A, Captain TBD, and no tasks assigned.\n\nOptional note (leave blank if this date was simply added by mistake):`,
    ''
  );
  if (note === null) return;

  try {
    setBusy(true);
    await api(
      `api/setup/scheduling-board/work-days/${dayId}`,
      commandOptions('DELETE', { note: String(note || '').trim() || null })
    );
    await board205Load();
    setAlert(`${label} removed.`, 'ok');
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}


async function board205AddCrew(dayId) {
  try {
    setBusy(true);
    await api(`api/setup/scheduling-board/work-days/${dayId}/crews`, commandOptions('POST', {}));
    await board205Load();
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}

function board205CrewDraft(crewNode) {
  return {
    am_planned_crew_count: nullableInteger(crewNode.querySelector('.setup-board205-crew-am')?.value),
    pm_planned_crew_count: nullableInteger(crewNode.querySelector('.setup-board205-crew-pm')?.value),
    captain_person_id: nullableInteger(crewNode.querySelector('.setup-board205-crew-captain-select')?.value)
  };
}

function board205CrewDraftMatches(crew, draft) {
  return ['am_planned_crew_count', 'pm_planned_crew_count', 'captain_person_id']
    .every(key => (crew?.[key] == null ? null : Number(crew[key])) === draft[key]);
}

function board205CrewSaveMessage(crewNode, text, failed = false) {
  const label = crewNode?.querySelector('.setup-board205-crew-save-status');
  if (!label) return;
  label.textContent = text;
  label.classList.toggle('save-failed', failed);
  const retry = crewNode.querySelector('.setup-board205-retry-crew');
  if (retry) retry.hidden = !failed;
}

// Do not discard edited values or re-render the whole multi-crew day when
// a Captain/crew size is autosaved: a different crew may be mid-edit.
// A failed save is announced and prevents task-drop until corrected.
async function board205SaveCrew(crewId, crewNode) {
  if (!appState.access?.can_manage_setup || !crewNode) return false;
  let state = board205CrewAutosaveState.get(crewId);
  if (!state) {
    state = { pending: null, promise: null };
    board205CrewAutosaveState.set(crewId, state);
  }
  state.pending = board205CrewDraft(crewNode);
  board205CrewSaveMessage(crewNode, 'Saving…');
  if (state.promise) return state.promise;

  state.promise = (async () => {
    let ok = true;
    while (state.pending) {
      const draft = state.pending;
      state.pending = null;
      const crew = board205CrewRow(crewId);
      if (!crew) {
        board205CrewSaveMessage(crewNode, 'Not saved — crew no longer exists', true);
        return false;
      }
      if (board205CrewDraftMatches(crew, draft)) continue;
      const am = draft.am_planned_crew_count;
      const pm = draft.pm_planned_crew_count;
      const captain = draft.captain_person_id;
      const invalidShift = (am != null && am < 1) || (pm != null && pm < 1);
      if (invalidShift) {
        board205CrewSaveMessage(crewNode, 'Not saved — enter 1 for Captain alone or clear for unstaffed shift', true);
        setAlert('Crew size 1 means Captain alone. Clear the field for no confirmed crew.', 'error');
        return false;
      }
      if (captain != null) {
        const conflict = (setupBoard205State.board.crews || []).find(other =>
          Number(other.setup_work_day_id) === Number(crew.setup_work_day_id) &&
          Number(other.setup_work_day_crew_id) !== Number(crewId) &&
          Number(other.captain_person_id) === Number(captain) &&
          ((am > 0 && Number(other.am_planned_crew_count) > 0) ||
           (pm > 0 && Number(other.pm_planned_crew_count) > 0))
        );
        if (conflict) {
          board205CrewSaveMessage(crewNode, 'Not saved — Captain already assigned to this shift', true);
          setAlert('Captain is already assigned to another crew in the same shift.', 'error');
          return false;
        }
      }
      const warnings = board205CrewCapacityWarnings(crewId, am, pm);
      if (warnings.length && !window.confirm(
        `SHORT CREW:\\n\\n${warnings.join('\\n')}\\n\\nSave this crew size anyway?`
      )) {
        board205CrewSaveMessage(crewNode, 'Not saved — crew size change cancelled', true);
        return false;
      }

      const priorCaptain = crew.captain_person_id == null ? null : Number(crew.captain_person_id);
      try {
        const result = await api(
          `api/setup/scheduling-board/crews/${crewId}`,
          commandOptions('PATCH', draft)
        );
        const saved = result?.crew || draft;
        crew.am_planned_crew_count = saved.am_planned_crew_count;
        crew.pm_planned_crew_count = saved.pm_planned_crew_count;
        crew.captain_person_id = saved.captain_person_id;
        crew.captain_display_name = board205CaptainCandidate(crew.captain_person_id)?.display_name ||
          (priorCaptain === draft.captain_person_id ? crew.captain_display_name : null);
        // Refresh only this crew's computed status; do not discard another
        // crew's unsaved form fields by rerendering the whole workday.
        const row = crewNode.closest?.('.setup-board205-crew-row');
        const dayNode = crewNode.closest?.('.setup-board205-day');
        const dayId = Number(crew.setup_work_day_id);
        const daySummary = dayNode?.querySelector('.setup-board205-day-staffing-text');
        if (daySummary) {
          daySummary.textContent = nextDayStaffingSummary(
            board205DayAssignments({setup_work_day_id:dayId}),
            board205CrewsForDay(dayId),
            setupBoard205State.board.tasks || []
          );
        }
        for (const shift of ['MORNING','AFTERNOON']) {
          const cell = row?.querySelector('.setup-board205-cell[data-shift="' + shift + '"]');
          const oldBanner = cell?.querySelector('.setup-board205-workload-banner');
          if (oldBanner) oldBanner.outerHTML = board205WorkloadBanner(crewId, shift);
          // Reflect the newly saved staffing in visible cards immediately;
          // no full board re-render (which could discard another unsaved edit).
          cell?.querySelectorAll('.setup-board205-assignment').forEach(card => {
            const item = (setupBoard205State.board.assignments || []).find(a =>
              Number(a.setup_work_day_task_id) === Number(card.dataset.assignmentId));
            if (!item) return;
            const task = board205Task(item.setup_session_task_id) || item;
            const planned = board205AssignmentPlannedCrew(item);
            const status = card.querySelector('.setup-board205-plan-staffing');
            if (status) status.innerHTML = '<strong>Planned crew:</strong> ' +
              board205Esc(planned ?? 'TBD') + ' · <strong>Est. labor:</strong> ' +
              board205Esc(board205LaborHoursText(planned, task.expected_duration_minutes));
            const captainText = card.querySelector('.setup-board205-assignment-captain');
            if (captainText) captainText.innerHTML = '<strong>Crew Captain:</strong> ' +
              board205Esc(crew.captain_display_name || 'TBD');
          });
        }
        const captainWarning = crewNode.querySelector('.setup-board205-captain-tbd-warning');
        if (captainWarning) captainWarning.hidden = crew.captain_person_id != null;
        if (priorCaptain !== draft.captain_person_id) {
          // Only update reusable Captain knowledge when the Captain really
          // changes; declining the optional promotion never cancels crew save.
          try {
            await board205MaybeLearnCaptainForCrewAssignments(crewId, draft.captain_person_id);
          } catch (error) {
            setAlert('Crew saved, but Captain task-learning needs review: ' + (error.message || error), 'error');
          }
        }
      } catch (error) {
        // Show the actual rejected API/SQL reason alongside the field. Never
        // imply persistence or silently revert the operator's unsaved input.
        const reason = String(error?.message || error || 'Unknown save failure');
        board205CrewSaveMessage(crewNode, 'Not saved — ' + reason, true);
        setAlert('Crew ' + (crew.crew_code || '') + ' NOT SAVED: ' + reason, 'error');
        ok = false;
        break;
      }
    }
    if (ok) board205CrewSaveMessage(crewNode, 'Saved');
    return ok;
  })();

  try {
    return await state.promise;
  } finally {
    state.promise = null;
  }
}

async function board205EnsureCrewSaved(crewId) {
  const node = document.querySelector(
    `.setup-board205-crew-label[data-crew-id="${Number(crewId)}"]`
  );
  if (!node) return false;
  return board205SaveCrew(crewId, node);
}

async function board205RemoveCrew(crewId) {
  const crew = board205CrewRow(crewId);
  if (!crew) return;
  if (!window.confirm(`Remove Crew ${crew.crew_code} from this work day? Only empty crews can be removed.`)) return;
  try {
    setBusy(true);
    await api(`api/setup/scheduling-board/crews/${crewId}`, commandOptions('DELETE'));
    await board205Load();
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}


function board205EndSort(dayId, shift, crewId) {
  const items = board205AssignmentsFor(dayId, shift, crewId);
  return items.length ? Math.max(...items.map((item) => Number(item.sort_order) || 0)) + 10 : 10;
}

function board205DraggedAssignmentItems(dragged) {
  const ids = dragged?.kind === 'assignments'
    ? dragged.ids || []
    : dragged?.kind === 'assignment'
      ? [dragged.id]
      : [];
  return [...new Set(ids.map((value) => Number(value)).filter((value) => value > 0))]
    .map(board205Assignment)
    .filter((item) => item && !item.historical_locked)
    .sort(board205CompareAssignmentVisualOrder);
}

function board205ConfirmAssignmentGroupPlacement(items, crewId, shift, preserveShifts = false) {
  const warnings = [];
  const destinationCrew = board205CrewRow(crewId);
  for (const item of items) {
    const intendedShift = preserveShifts ? item.shift_code : shift;
    const changedPlacement = (
      Number(item.setup_work_day_id) !== Number(destinationCrew?.setup_work_day_id)
      || String(item.shift_code === 'ALL_DAY' ? 'MORNING' : item.shift_code) !== String(intendedShift)
      || Number(item.setup_work_day_crew_id) !== Number(crewId)
    );
    if (!changedPlacement) continue;
    const task = board205Task(item.setup_session_task_id) || item;
    if (!board205RequireEstimates(task)) return false;
    for (const warning of board205PlacementWarnings(task, crewId, intendedShift)) {
      warnings.push(`${task.task_name || item.task_name}: ${warning}`);
    }
  }
  if (!warnings.length) return true;
  const noun = items.length === 1 ? 'this task' : `${items.length} selected tasks`;
  return window.confirm(`${warnings.join('\n\n')}\n\nMove ${noun} anyway?`);
}

async function board205MaybeLearnCaptainForTasks(tasks, crewId) {
  const crew = board205CrewRow(crewId);
  const captainPersonId = crew?.captain_person_id == null ? null : Number(crew.captain_person_id);
  if (captainPersonId == null) return;

  const uniqueTasks = new Map();
  for (const task of tasks || []) {
    if (
      task?.task_origin === 'REUSABLE'
      && !board205TaskHasReusableCaptain(task, captainPersonId)
    ) {
      uniqueTasks.set(Number(task.setup_session_task_id), task);
    }
  }
  const missing = [...uniqueTasks.values()];
  if (!missing.length) return;
  if (missing.length === 1) {
    await board205MaybeLearnCaptainForTask(missing[0], crewId, captainPersonId);
    return;
  }

  const person = board205CaptainCandidate(captainPersonId);
  const name = person?.display_name || crew?.captain_display_name || `Person ${captainPersonId}`;
  const confirmed = window.confirm(
    `${name} is Captain of destination Crew ${crew?.crew_code || ''}.\n\nOK = Add/promote ${name} as a reusable Captain for ${missing.length} moved reusable tasks.\nCancel = Keep the schedule move only.\n\nExisting Captains will remain.`
  );
  if (!confirmed) return;

  for (const task of missing) {
    await api(
      `api/setup/scheduling-board/season-tasks/${task.setup_session_task_id}/crew-captain/${crewId}/promote`,
      commandOptions('POST', {})
    );
  }
}

// Drop a task/group directly on a destination day: create its Crew in the
// SAME audited PostgreSQL transaction as the placement. Existing AM and PM
// assignments keep their actual shift even if the group lands on an AM zone.
async function board205DropToNewCrew(dragged, dayId, targetShift) {
  if (!dragged || !appState.access?.can_manage_setup) return;
  const day = (setupBoard205State.board.work_days || []).find(
    row => Number(row.setup_work_day_id) === Number(dayId)
  );
  if (!day || String(day.day_status || '').toUpperCase() === 'CANCELLED') {
    setAlert('Choose an active Setup day to create a crew.', 'error');
    return;
  }
  let items = [];
  if (dragged.kind === 'task') {
    const task = board205Task(dragged.id);
    if (!task || task.effective_complete || task.task_action_type === 'GATE'
        || !board205RequireEstimates(task)) return;
    if (!board205RequireResolvedTaskAssignments(task)) return;
    items = [{kind:'task', id:Number(task.setup_session_task_id), shift:targetShift}];
  } else {
    const ids = dragged.kind === 'assignments' ? dragged.ids || []
      : dragged.kind === 'assignment' ? [dragged.id] : [];
    const assigned = board205DraggedAssignmentItems(dragged);
    if (!assigned.length || assigned.length !== new Set(ids.map(Number)).size) {
      setAlert('Selected work contains a locked or missing assignment. Nothing moved.', 'error');
      return;
    }
    if (assigned.some(item => !['MORNING','AFTERNOON'].includes(item.shift_code))) {
      setAlert('Legacy All Day assignments require separate review. Nothing moved.', 'error');
      return;
    }
    if (assigned.some(item => board205PastUnreportedMove(item, dayId, item.shift_code, 0))
        && !window.confirm('Confirm: no work was performed on the past unreported assignments being moved. If work happened, Cancel and Report Work first. Move them?')) return;
    items = assigned.map(item => ({
      kind:'assignment', id:Number(item.setup_work_day_task_id), shift:item.shift_code
    }));
  }
  if (!items.length) return;

  const mixed = new Set(items.map(item => item.shift)).size > 1;
  const label = 'Setup Day ' + (day.setup_day_number || '—') + ' / ' + day.work_date;
  if (!window.confirm(
    'Create a new crew on ' + label + ' and move ' + items.length
    + ' task' + (items.length === 1 ? '' : 's') + '?\n\n'
    + (mixed ? 'Existing AM and PM shifts will both be preserved.\n'
       : 'Unscheduled work uses the selected AM/PM drop column.\n')
    + 'Afterward select the Captain and crew count; they save automatically.'
    + '\n\nAll selected placements succeed together, or none move.'
  )) return;

  let committed = false;
  try {
    setBusy(true);
    const response = await api(
      'api/setup/scheduling-board/work-days/' + dayId + '/crews/with-tasks',
      commandOptions('POST', {items})
    );
    committed = true;
    board205ClearAssignmentSelection(false);
    await board205Load();
    const crew = response?.result?.crew;
    const node = document.querySelector(
      '.setup-board205-crew-label[data-crew-id="' +
      Number(crew?.setup_work_day_crew_id) + '"]'
    );
    node?.scrollIntoView({block:'center',behavior:'auto'});
    setAlert('Created Crew ' + (crew?.crew_code || '—') + ' on ' + label +
      '. ' + items.length + ' task' + (items.length === 1 ? '' : 's') +
      ' placed. Captain and crew count save automatically.', 'ok');
  } catch (error) {
    const explanation = committed
      ? 'Crew and tasks were saved, but the board could not refresh. Reload before editing.'
      : 'No new crew or task move was committed. Original assignments are preserved.';
    setAlert(explanation + ' ' + (error.message || error), 'error');
    window.alert(explanation + '\n\n' + (error.message || error));
  } finally {
    setupBoard205State.dragged = null;
    setBusy(false);
  }
}

async function board205DropToCell(dragged, dayId, shift, crewId, requestedSort) {
  if (!dragged || !appState.access?.can_manage_setup) return;
  // Await any pending Captain/crew edits before using this drop destination.
  // Do not move scheduled work into a shift with a failed unsaved crew change.
  if (!await board205EnsureCrewSaved(crewId)) return;
  let movedCount = 0;
  let totalMoveCount = 0;

  try {
    setBusy(true);
    if (dragged.kind === 'task') {
      const task = board205Task(dragged.id);
      if (!task || task.effective_complete || task.task_action_type === 'GATE') return;
      if (!board205RequireResolvedTaskAssignments(task)) return;
      if (!board205ConfirmPlacement(task, crewId, shift)) return;
      const sortOrder = requestedSort == null ? board205EndSort(dayId, shift, crewId) : requestedSort;
      await api('api/setup/scheduling-board/assignments', commandOptions('POST', {
        setup_work_day_id: dayId,
        setup_session_task_id: task.setup_session_task_id,
        shift_code: shift,
        setup_work_day_crew_id: crewId,
        sort_order: sortOrder
      }));
      await board205MaybeLearnCaptainForTask(task, crewId);
      await board205Load();
      return;
    }

    const items = board205DraggedAssignmentItems(dragged);
    if (!items.length) return;
    totalMoveCount = items.length;
    // Crossing dates with mixed AM/PM must never put the whole selection
    // into the shift of the drop cell. Deliberate same-day shift moves remain.
    const preserveShifts = items.length > 1 &&
      new Set(items.map(item => item.shift_code)).size > 1 &&
      items.some(item => Number(item.setup_work_day_id) !== Number(dayId));
    if (items.some(item => board205PastUnreportedMove(item, dayId,
        preserveShifts ? item.shift_code : shift, crewId)) && !window.confirm(
        'Confirm: no work was performed on the past unreported assignments being moved. If work happened, Cancel and Report Work first. Move them?')) return;
    if (!board205ConfirmAssignmentGroupPlacement(items, crewId, shift, preserveShifts)) return;

    const sortByShift = new Map();
    const movedTasks = [];
    for (const item of items) {
      const destinationShift = preserveShifts ? item.shift_code : shift;
      const start = requestedSort != null && !preserveShifts
        ? Number(requestedSort) - Math.max(items.length - 1, 0)
        : board205EndSort(dayId, destinationShift, crewId);
      const sortOrder = sortByShift.has(destinationShift)
        ? sortByShift.get(destinationShift) + 10 : start;
      sortByShift.set(destinationShift, sortOrder);
      await api(
        `api/setup/scheduling-board/assignments/${item.setup_work_day_task_id}`,
        commandOptions('PATCH', {
          setup_work_day_id: dayId,
          shift_code: destinationShift,
          setup_work_day_crew_id: crewId,
          sort_order: sortOrder
        })
      );
      movedCount += 1;
      const task = board205Task(item.setup_session_task_id);
      if (task) movedTasks.push(task);
    }

    await board205MaybeLearnCaptainForTasks(movedTasks, crewId);
    board205ClearAssignmentSelection(false);
    await board205Load();
    if (movedCount > 1) {
      const crew = board205CrewRow(crewId);
      setAlert(
        `${movedCount} tasks moved to Crew ${crew?.crew_code || '—'} · ${preserveShifts ? 'Original AM/PM shifts preserved' : (shift === 'MORNING' ? 'AM' : 'PM')}.`,
        'ok'
      );
    }
  } catch (error) {
    let prefix = '';
    if (totalMoveCount && movedCount && movedCount < totalMoveCount) {
      prefix = `${movedCount} of ${totalMoveCount} selected tasks moved before the operation stopped. `;
    } else if (totalMoveCount > 1 && movedCount === totalMoveCount) {
      prefix = `All ${totalMoveCount} schedule moves completed, but a follow-up action failed. `;
    }
    board205ClearAssignmentSelection(false);
    try { await board205Load(); } catch (_reloadError) {}
    setAlert(prefix + (error.message || error), 'error');
    window.alert(prefix + (error.message || error));
  } finally {
    setupBoard205State.dragged = null;
    setBusy(false);
  }
}

async function board205NudgeAssignment(item, direction) {
  if (!item || item.historical_locked) return;
  const peers = board205AssignmentsFor(item.setup_work_day_id, item.shift_code, item.setup_work_day_crew_id);
  const index = peers.findIndex((row) => Number(row.setup_work_day_task_id) === Number(item.setup_work_day_task_id));
  const neighbor = peers[index + direction];
  if (!neighbor) return;
  const newSort = direction < 0
    ? Number(neighbor.sort_order) - 1
    : Number(neighbor.sort_order) + 1;
  try {
    await api(`api/setup/scheduling-board/assignments/${item.setup_work_day_task_id}`, commandOptions('PATCH', {
      setup_work_day_id: item.setup_work_day_id,
      shift_code: item.shift_code === 'ALL_DAY' ? 'MORNING' : item.shift_code,
      setup_work_day_crew_id: item.setup_work_day_crew_id,
      sort_order: newSort
    }));
    await board205Load();
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  }
}

async function board205RemoveAssignment(item) {
  if (!item || item.historical_locked) return;
  if (!window.confirm(`No work was performed on this assignment. Unschedule "${item.task_name}"? The scheduling audit is retained; no work report will be created.`)) return;
  try {
    await api(`api/setup/scheduling-board/assignments/${item.setup_work_day_task_id}`, commandOptions('DELETE'));
    await board205Load();
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  }
}

function board205PopulateDialogSelects() {
  const daySelect = document.getElementById('setup-board205-schedule-day');
  if (daySelect) {
    daySelect.innerHTML = (setupBoard205State.board.work_days || []).map((day) => (
      `<option value="${day.setup_work_day_id}">Day ${board205Esc(day.setup_day_number)} · ${board205Esc(day.day_of_week)} · ${board205Esc(day.work_date)}</option>`
    )).join('');
    board205PopulateCrewSelect(Number(daySelect.value || 0));
  }

  const stageSelect = document.getElementById('setup-board205-season-stage');
  if (stageSelect) {
    stageSelect.innerHTML = '<option value="">Site-wide / Infrastructure</option>' + (appState.stages || []).map((stage) => (
      `<option value="${stage.stage_id}">${board205Esc(stage.stage_key)} — ${board205Esc(stage.stage_name)}</option>`
    )).join('');
  }

  board205PopulateScenes();
  board205PopulateSeasonPlacementOptions();
  board205PopulateWorkOrderOptions();
}

function board205PopulateSeasonPlacementOptions(
  selectedPrerequisiteId = null,
  selectedDownstreamId = null
) {
  const stageValue = document.getElementById('setup-board205-season-stage')?.value || '';
  const stageId = stageValue ? Number(stageValue) : null;
  const editId = Number(setupBoard205State.editSeasonTaskId || 0);
  const prior = document.getElementById('setup-board205-season-prereq');
  const downstream = document.getElementById('setup-board205-season-downstream');
  const currentPrior = selectedPrerequisiteId == null ? String(prior?.value || '') : String(selectedPrerequisiteId || '');
  const currentDownstream = selectedDownstreamId == null ? String(downstream?.value || '') : String(selectedDownstreamId || '');

  const selectedIds = new Set(
    [currentPrior, currentDownstream]
      .filter(Boolean)
      .map((value) => Number(value))
  );
  const tasks = (setupBoard205State.board.tasks || []).filter((task) => (
    Number(task.setup_session_task_id) !== editId
    && (
      selectedIds.has(Number(task.setup_session_task_id))
      || (stageId == null ? task.stage_id == null : Number(task.stage_id) === stageId)
    )
  ));
  const options = '<option value="">— none —</option>' + tasks.map((task) => (
    `<option value="${task.setup_session_task_id}">${board205Esc(task.planned_order ?? '—')} — ${board205Esc(task.task_name)}</option>`
  )).join('');

  if (prior) {
    prior.innerHTML = options;
    if (currentPrior && [...prior.options].some((option) => option.value === currentPrior)) {
      prior.value = currentPrior;
    }
  }
  if (downstream) {
    downstream.innerHTML = options;
    if (currentDownstream && [...downstream.options].some((option) => option.value === currentDownstream)) {
      downstream.value = currentDownstream;
    }
  }

  const note = document.getElementById('setup-board205-season-placement-note');
  if (note) {
    const extra = [];
    if (setupBoard205State.seasonPlacementOriginal.extraPrerequisiteNames.length) {
      extra.push(
        'Additional prerequisite(s) preserved: '
        + setupBoard205State.seasonPlacementOriginal.extraPrerequisiteNames.join('; ')
      );
    }
    if (setupBoard205State.seasonPlacementOriginal.extraDownstreamNames.length) {
      extra.push(
        'Additional downstream dependency/dependencies preserved: '
        + setupBoard205State.seasonPlacementOriginal.extraDownstreamNames.join('; ')
      );
    }
    note.textContent = extra.join(' · ');
    note.hidden = !extra.length;
  }
}

function board205WorkOrderLabel(wo) {
  const problem = String(wo?.problem || '').trim();
  return `WO ${wo?.work_order_id}${problem ? ` · ${problem}` : ''}`;
}

function board205WorkOrderMatches(wo, search) {
  const terms = String(search || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return false;
  const haystack = [
    wo.work_order_id,
    `wo ${wo.work_order_id}`,
    wo.problem || ''
  ].join(' ').toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function board205PopulateWorkOrderOptions(selectedId = null) {
  const select = document.getElementById('setup-board205-season-work-order');
  const results = document.getElementById('setup-board205-season-work-order-results');
  if (!select) return;

  const search = String(
    document.getElementById('setup-board205-season-work-order-search')?.value || ''
  ).trim();
  const selected = selectedId == null ? String(select.value || '') : String(selectedId || '');
  const allRows = setupBoard205State.board.work_orders || [];
  const selectedRow = selected
    ? allRows.find((wo) => String(wo.work_order_id) === selected)
    : null;
  const rows = search
    ? allRows.filter((wo) => board205WorkOrderMatches(wo, search)).slice(0, 20)
    : [];

  const optionRows = [...rows];
  if (selectedRow && !optionRows.some((wo) => String(wo.work_order_id) === selected)) {
    optionRows.unshift(selectedRow);
  }

  select.innerHTML = '<option value="">No Work Order</option>' + optionRows.map((wo) => (
    `<option value="${wo.work_order_id}">${board205Esc(board205WorkOrderLabel(wo))}</option>`
  )).join('');
  if (selected && [...select.options].some((option) => option.value === selected)) {
    select.value = selected;
  }

  if (!results) return;
  if (!search) {
    results.innerHTML = selectedRow
      ? `<div class="setup-board205-work-order-help">Selected: <strong>${board205Esc(board205WorkOrderLabel(selectedRow))}</strong>. Type part of the Work Order problem or a WO number to change it.</div>`
      : '<div class="setup-board205-work-order-help">Type part of the Work Order problem or a WO number. The full open Work Order list is intentionally not shown.</div>';
    return;
  }
  if (!rows.length) {
    results.innerHTML = `<div class="setup-board205-work-order-help">No open Work Orders match “${board205Esc(search)}”.</div>`;
    return;
  }

  results.innerHTML = rows.slice(0, 12).map((wo) => (
    `<button type="button" class="setup-board205-work-order-result" data-work-order-id="${wo.work_order_id}">${board205Esc(board205WorkOrderLabel(wo))}</button>`
  )).join('');
}

function board205PopulateCrewSelect(dayId, selectedCrewId = null) {
  const crewSelect = document.getElementById('setup-board205-schedule-crew');
  if (!crewSelect) return;
  const crews = board205CrewsForDay(dayId);
  crewSelect.innerHTML = crews.map((crew) => (
    `<option value="${crew.setup_work_day_crew_id}">Crew ${board205Esc(crew.crew_code)} · ${board205Esc(crew.captain_display_name || 'Captain not assigned')}</option>`
  )).join('') + '<option value="NEW_CREW">+ Add captain to this day</option>';
  if (selectedCrewId != null) crewSelect.value = String(selectedCrewId);
  board205ScheduleCaptainVisibility();
}

// Keep staffing inside the task dialog; nothing is written until Save Assignment.
function board205ScheduleCaptainVisibility() {
  const adding = document.getElementById('setup-board205-schedule-crew')?.value === 'NEW_CREW';
  const row = document.getElementById('setup-board205-schedule-captain-row');
  const select = document.getElementById('setup-board205-schedule-captain');
  if (!row || !select) return;
  row.hidden = !adding;
  select.disabled = !adding;
  select.required = adding;
  const size = document.getElementById('setup-board205-schedule-size');
  const note = document.getElementById('setup-board205-schedule-size-note');
  if (!size || !note) return;
  const dayId = Number(document.getElementById('setup-board205-schedule-day').value || 0);
  const shift = document.getElementById('setup-board205-schedule-shift').value;
  const crewId = document.getElementById('setup-board205-schedule-crew').value;
  const crew = adding ? board205CrewsForDay(dayId).find(
    item => Number(item.captain_person_id) === Number(select.value || 0))
    : board205CrewsForDay(dayId).find(item => String(item.setup_work_day_crew_id) === crewId);
  board205ScheduleExistingNotice();
  size.readOnly = false;
  size.value = crew ? (board205PlannedCrewForShift(crew, shift) ?? '') : (select.value ? '1' : '');
  note.textContent = crew
    ? 'Includes the Captain. Changes apply to all tasks for this crew and work period.'
    : 'Total people, including the Captain. Starts at 1; increase for additional crew.';
}

function board205PopulateScenes() {
  const stageId = Number(document.getElementById('setup-board205-season-stage')?.value || 0);
  const scene = document.getElementById('setup-board205-season-scene');
  if (!scene) return;
  const scenes = (setupNextState?.scenes || []).filter((item) => Number(item.stage_id) === stageId);
  scene.innerHTML = '<option value="">Stage-level / General</option>' + scenes.map((item) => (
    `<option value="${item.lor_scene_id}">${board205Esc(item.scene_name)}</option>`
  )).join('');
  scene.disabled = !stageId;
}


// Readiness does not imply that a past day has no assignment for this task.
function board205PastUnreportedMove(item, dayId, shift, crewId) {
  if (!item || nextAssignmentReported(item) || item.historical_locked) return false;
  const day = (setupBoard205State.board.work_days || []).find(row =>
    Number(row.setup_work_day_id) === Number(item.setup_work_day_id));
  const date = day?.work_date || item.work_date;
  return Boolean(date && date < nextSetupLocalDate() && (
    Number(item.setup_work_day_id) !== Number(dayId)
    || String(item.shift_code) !== String(shift)
    || Number(item.setup_work_day_crew_id) !== Number(crewId)));
}

function board205ScheduleExistingAssignment() {
  const target = setupBoard205State.scheduleTarget;
  if (target?.kind !== 'task') return null;
  const dayId = Number(document.getElementById('setup-board205-schedule-day')?.value || 0);
  const board = setupBoard205State.board;
  const assignments = (board.assignments || []).filter(item =>
    Number(item.setup_session_task_id) === Number(target.id));
  // Same-day duplicates are rejected even when a report already exists.
  return assignments.find(item => Number(item.setup_work_day_id) === dayId)
    || assignments.find(item => !nextAssignmentReported(item)
      && String((board.work_days || []).find(day => Number(day.setup_work_day_id)
        === Number(item.setup_work_day_id))?.day_status || item.day_status || '').toUpperCase() !== 'CANCELLED')
    || null;
}

function board205RequireResolvedTaskAssignments(task) {
  const board = setupBoard205State.board;
  const pending = (board.assignments || []).some(item =>
    Number(item.setup_session_task_id) === Number(task?.setup_session_task_id)
    && !nextAssignmentReported(item)
    && String((board.work_days || []).find(day => Number(day.setup_work_day_id)
      === Number(item.setup_work_day_id))?.day_status || item.day_status || '').toUpperCase() !== 'CANCELLED');
  if (!pending) return true;
  board205OpenScheduleDialog({kind:'task', id:Number(task.setup_session_task_id)});
  return false;
}

function board205ScheduleExistingNotice() {
  const notice = document.getElementById('setup-board205-schedule-existing');
  const save = document.getElementById('setup-board205-schedule-save');
  const heading = document.getElementById('setup-board205-schedule-task-name');
  const target = setupBoard205State.scheduleTarget;
  const assignment = target?.kind === 'assignment' ? board205Assignment(target.id) : null;
  const task = board205Task(assignment?.setup_session_task_id || target?.id);
  const mode = document.getElementById('setup-board205-schedule-heading');
  const original = document.getElementById('setup-board205-schedule-original');
  if (mode) mode.textContent = assignment ? 'Edit existing assignment' : 'Schedule Annual Task';
  if (save) save.textContent = assignment ? 'Save existing assignment' : 'Save Assignment';
  const noWorkRow = document.getElementById('setup-board205-schedule-no-work-row');
  if (noWorkRow) noWorkRow.hidden = !assignment;
  if (original) {
    original.hidden = !assignment;
    const crew = assignment ? board205CrewRow(assignment.setup_work_day_crew_id) : null;
    const day = assignment ? (setupBoard205State.board.work_days || []).find(row =>
      Number(row.setup_work_day_id) === Number(assignment.setup_work_day_id)) : null;
    original.textContent = assignment ? `Editing the existing assignment from ${day?.work_date || assignment.work_date} · ${assignment.shift_code} · Crew ${crew?.crew_code || assignment.crew_lane || ''} · ${crew?.captain_display_name || 'Captain not assigned'}. Saving updates this assignment; it does not create another.` : '';
  }
  if (heading) heading.textContent = task ? `Task ${task.setup_task_id || task.setup_session_task_id} · ${task.task_name}` : '';
  const existing = board205ScheduleExistingAssignment();
  if (save) save.disabled = Boolean(existing);
  if (!notice) return;
  notice.hidden = !existing;
  if (!existing) { notice.replaceChildren(); return; }
  const crew = board205CrewRow(existing.setup_work_day_crew_id);
  const day = (setupBoard205State.board.work_days || []).find(row =>
    Number(row.setup_work_day_id) === Number(existing.setup_work_day_id));
  notice.innerHTML = `<p>This task already has an assignment on ${board205Esc(day?.work_date || existing.work_date)} · ${board205Esc(existing.shift_code)} · Crew ${board205Esc(crew?.crew_code || '')} · ${board205Esc(crew?.captain_display_name || 'Captain not assigned')}. Resolve that assignment before scheduling another date: report actual work, or move/unschedule it if no work occurred.</p>
    <button type="button" class="secondary" data-existing-open>Open existing assignment</button>
    <button type="button" data-existing-report>Report Work / review report</button>
    ${!existing.historical_locked && !nextAssignmentReported(existing) ? '<button type="button" class="secondary" data-existing-move>Move — no work performed</button><button type="button" class="secondary" data-existing-unschedule>Unschedule — no work performed</button>' : ''}`;
  notice.querySelector('[data-existing-open]').addEventListener('click', () => {
    document.getElementById('setup-board205-schedule-dialog').close();
    if (existing.historical_locked) board205RevealScheduledAssignment(existing);
    else board205OpenScheduleDialog({kind:'assignment', id:Number(existing.setup_work_day_task_id)});
  });
  notice.querySelector('[data-existing-move]')?.addEventListener('click', async () => {
    document.getElementById('setup-board205-schedule-dialog').close();
    try {
      await setup205OpenManagerRecord('report', Number(existing.setup_work_day_task_id));
      nextOpenRescheduleNoWorkDialog(Number(existing.setup_work_day_task_id));
    } catch (error) { setAlert(error.message || error, 'error'); }
  });
  notice.querySelector('[data-existing-unschedule]')?.addEventListener('click', async () => {
    await board205RemoveAssignment(existing);
    board205ScheduleExistingNotice();
  });
  notice.querySelector('[data-existing-report]').addEventListener('click', async () => {
    document.getElementById('setup-board205-schedule-dialog').close();
    try { await setup205OpenManagerRecord('report', Number(existing.setup_work_day_task_id)); }
    catch (error) { setAlert(error.message || error, 'error'); }
  });
}

function board205OpenScheduleDialog(target) {
  const dialog = document.getElementById('setup-board205-schedule-dialog');
  if (!dialog) return;
  setupBoard205State.scheduleTarget = target;
  const noWork = document.getElementById('setup-board205-schedule-no-work');
  if (noWork) noWork.checked = false;
  document.getElementById('setup-board205-schedule-captain').innerHTML =
    board205CaptainOptions().replace('>TBD</option>', '>Choose Captain</option>');
  board205PopulateDialogSelects();

  const daySelect = document.getElementById('setup-board205-schedule-day');
  if (target.kind === 'assignment') {
    const item = board205Assignment(target.id);
    if (!item || item.historical_locked) return;
    daySelect.value = String(item.setup_work_day_id);
    board205PopulateCrewSelect(item.setup_work_day_id, item.setup_work_day_crew_id);
    document.getElementById('setup-board205-schedule-shift').value = item.shift_code === 'ALL_DAY' ? 'MORNING' : item.shift_code;
  } else {
    board205PopulateCrewSelect(Number(daySelect.value || 0));
  }
  board205ScheduleCaptainVisibility();
  const planningTask = board205Task(target.kind === 'task' ? target.id : board205Assignment(target.id)?.setup_session_task_id);
  board205PopulateInlinePlanning(planningTask);
  board205ScheduleMessage('');
  dialog.showModal();
}

async function board205SubmitScheduleDialog(event) {
  event.preventDefault();
  const target = setupBoard205State.scheduleTarget;
  if (!target || !appState.access?.can_manage_setup) return;
  if (board205ScheduleExistingAssignment()) {
    board205ScheduleExistingNotice();
    return;
  }
  const dayId = Number(document.getElementById('setup-board205-schedule-day').value || 0);
  const shift = document.getElementById('setup-board205-schedule-shift').value;
  const crewChoice = document.getElementById('setup-board205-schedule-crew').value;
  const addingCaptain = crewChoice === 'NEW_CREW';
  const captainId = addingCaptain
    ? Number(document.getElementById('setup-board205-schedule-captain').value || 0) : null;
  if (!dayId || (addingCaptain && !board205CaptainCandidate(captainId))) return;
  // Reuse a Captain's existing day crew when selected through the add picker.
  const existingCrew = addingCaptain ? board205CrewsForDay(dayId).find(
    crew => Number(crew.captain_person_id) === captainId) : null;
  let crewId = existingCrew ? Number(existingCrew.setup_work_day_crew_id)
    : addingCaptain ? null : Number(crewChoice || 0);
  const creatingCrew = addingCaptain && !existingCrew;
  if (!creatingCrew && !crewId) return;
  const sizeValue = document.getElementById('setup-board205-schedule-size').value;
  const crewSize = sizeValue !== '' ? Number(sizeValue) : null;
  if (crewSize != null && (!Number.isInteger(crewSize) || crewSize < 1)) {
    board205ScheduleMessage('Crew size must be a whole number of at least 1, or blank if unknown.');
    return;
  }

  const item = target.kind === 'assignment' ? board205Assignment(target.id) : null;
  let task = target.kind === 'task'
    ? board205Task(target.id)
    : board205Task(item?.setup_session_task_id);
  const changedPlacement = target.kind === 'task' || (
    item
    && (
      Number(item.setup_work_day_id) !== Number(dayId)
      || String(item.shift_code === 'ALL_DAY' ? 'MORNING' : item.shift_code) !== String(shift)
      || Number(item.setup_work_day_crew_id) !== Number(crewId)
    )
  );
  if (item && board205PastUnreportedMove(item, dayId, shift, crewId)
      && !document.getElementById('setup-board205-schedule-no-work')?.checked) {
    const original = document.getElementById('setup-board205-schedule-original');
    if (original) original.textContent = 'Not saved. Report actual work, or confirm that no work was performed before moving this assignment.';
    document.getElementById('setup-board205-schedule-no-work')?.focus();
    return;
  }
  let planningDraft = null;
  if (changedPlacement && board205NeedsInlinePlanning(task)) {
    planningDraft = board205InlinePlanningDraft(task);
    const missing = board205MissingEstimates(planningDraft);
    if (missing.length || (planningDraft.normal_crew_max != null && planningDraft.normal_crew_max < planningDraft.normal_crew_min)) {
      board205ScheduleMessage(missing.length ? `Enter estimated ${missing.join(', ')} below.` : 'Crew maximum must be at least the crew minimum.');
      return;
    }
    task = {...task, ...planningDraft};
  }
  if (changedPlacement && !board205ConfirmPlacement(task, crewId, shift, crewSize)) return;

  try {
    setBusy(true);
    // Save estimates through the existing governed endpoint. Keep the assignment
    // selections intact if either request fails; do not reload or close early.
    if (planningDraft) {
      await api(`api/setup/scheduling-board/season-tasks/${task.setup_session_task_id}/planning-info`,
        commandOptions('PATCH', planningDraft));
      Object.assign(board205Task(task.setup_session_task_id), planningDraft);
      board205PopulateInlinePlanning(task);
    }
    const sortOrder = board205EndSort(dayId, shift, crewId);
    if (creatingCrew || crewId) {
      const payload = {
        captain_person_id: captainId,
        existing_crew_id: creatingCrew ? null : crewId,
        staffing_shift: creatingCrew ? null : shift,
        am_planned_crew_count: shift === 'MORNING' ? crewSize : null,
        pm_planned_crew_count: shift === 'AFTERNOON' ? crewSize : null,
        items: [{kind: target.kind, id: Number(target.id), shift, sort_order: sortOrder}]
      };
      // Group drag retains original shifts; only this explicit single move overrides it.
      if (target.kind === 'assignment') payload.assignment_shift = shift;
      const result = await api(`api/setup/scheduling-board/work-days/${dayId}/crews/with-tasks`,
        commandOptions('POST', payload));
      crewId = Number(result.crew.setup_work_day_crew_id);
    }
    if (task) await board205MaybeLearnCaptainForTask(task, crewId, captainId);
    document.getElementById('setup-board205-schedule-dialog').close();
    await board205Load();
  } catch (error) {
    board205ScheduleMessage(String(error.message || error));
  } finally {
    setBusy(false);
  }
}

async function board205AddWorkDay(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const volunteerNote = document.getElementById('setup-board205-volunteer-note').value.trim() || null;
  const existing = board205ExistingWorkDayDates();
  const dates = [...setupBoard205State.workDaySelection]
    .filter((date) => !existing.has(date))
    .sort();
  if (!dates.length) return;

  const sundays = dates.filter((date) => new Date(date + 'T00:00:00Z').getUTCDay() === 0);
  if (
    sundays.length
    && !window.confirm(
      sundays.join(', ') + (sundays.length === 1 ? ' is a Sunday' : ' are Sundays') +
      '. MSB normally avoids Sunday Setup work. Add ' +
      (sundays.length === 1 ? 'it' : 'them') + ' deliberately anyway?'
    )
  ) return;

  let created = 0;
  try {
    setBusy(true);
    for (const date of dates) {
      if (board205ExistingWorkDayDates().has(date)) continue;
      await api('api/setup/scheduling-board/work-days', commandOptions('POST', {
        season_year: Number(appState.seasonYear),
        work_date: date,
        setup_day_number: null,
        day_status: 'PLANNED',
        volunteer_note: volunteerNote
      }));
      created += 1;
    }
    setupBoard205State.workDaySelection.clear();
    form.reset();
    setupBoard205State.workDayPickerExpanded = false;
    const showEmptyDays = document.getElementById('setup-board205-show-empty-days');
    if (showEmptyDays) showEmptyDays.checked = true;
    await board205Load();
    setAlert(String(created) + ' Work Day' + (created === 1 ? '' : 's') + ' added.', 'ok');
  } catch (error) {
    setupBoard205State.workDaySelection.clear();
    await board205Load();
    setAlert(
      created
        ? String(created) + ' Work Day' + (created === 1 ? '' : 's') + ' added before the next date failed: ' + (error.message || error)
        : (error.message || error),
      'error'
    );
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}


function board205OpenPlanningInfoDialog(sessionTaskId = null, reusableTaskId = null) {
  const reusableId = Number(reusableTaskId || 0) || null;
  const task = sessionTaskId
    ? board205Task(sessionTaskId)
    : (setupBoard205State.board.tasks || []).find(
        (row) => Number(row.setup_task_id) === Number(reusableId)
      );
  if (!task) return;
  // Keep the Production quick Planning Info editor for both reusable and
  // annual tasks. "Open Full Reusable Task" remains a separate opt-in path.
  const dialog = document.getElementById('setup-board205-planning-dialog');
  const form = document.getElementById('setup-board205-planning-form');
  if (!dialog || !form) return;

  setupBoard205State.editPlanningTaskId = sessionTaskId || null;
  setupBoard205State.editPlanningReusableTaskId = Number(task.setup_task_id || reusableId || 0) || null;

  form.reset();
  document.getElementById('setup-board205-planning-heading').textContent = `Edit Planning Info — ${task.task_name}`;

  const reusablePlanning = board205HistoricalReviewMode() && task.task_origin === 'REUSABLE';
  document.getElementById('setup-board205-planning-origin').textContent = reusablePlanning
    ? 'Updates current reusable planning knowledge. Historical 2025 facts are not changed.'
    : task.task_origin === 'REUSABLE'
      ? 'Updates reusable task knowledge and the current annual planning snapshot.'
      : 'Updates this season-only annual task only.';

  document.getElementById('setup-board205-planning-crew-min').value = task.normal_crew_min ?? '';
  document.getElementById('setup-board205-planning-crew-max').value = task.normal_crew_max ?? '';
  const total = Number(task.expected_duration_minutes || 0);
  document.getElementById('setup-board205-planning-hours').value = total ? Math.floor(total / 60) : '';
  document.getElementById('setup-board205-planning-minutes').value = total ? total % 60 : '';
  document.getElementById('setup-board205-planning-effort').value = task.effort_level || '';
  document.getElementById('setup-board205-planning-readiness').value = task.readiness_note || '';
  document.getElementById('setup-board205-planning-weather').value = task.weather_note || '';
  document.getElementById('setup-board205-planning-completion').value = task.completion_point || '';

  const reusableNotesRow = document.getElementById('setup-board205-planning-reusable-notes-row');
  const reusableNotes = document.getElementById('setup-board205-planning-reusable-notes');
  if (reusableNotesRow && reusableNotes) {
    reusableNotesRow.hidden = task.task_origin !== 'REUSABLE';
    reusableNotes.value = task.reusable_notes || '';
  }

  const fullTask = document.getElementById('setup-board205-open-full-reusable');
  if (fullTask) {
    fullTask.hidden = task.task_origin !== 'REUSABLE' || !setupBoard205State.editPlanningReusableTaskId;
  }

  dialog.showModal();
}

function board205PlanningMinutes() {
  const hours = nullableInteger(document.getElementById('setup-board205-planning-hours').value) || 0;
  const minutes = nullableInteger(document.getElementById('setup-board205-planning-minutes').value) || 0;
  const total = hours * 60 + minutes;
  return total > 0 ? total : null;
}

function board205PlanningDraft() {
  return {
    normal_crew_min: nullableInteger(document.getElementById('setup-board205-planning-crew-min').value),
    normal_crew_max: nullableInteger(document.getElementById('setup-board205-planning-crew-max').value),
    expected_duration_minutes: board205PlanningMinutes(),
    effort_level: document.getElementById('setup-board205-planning-effort').value || null,
    readiness_note: document.getElementById('setup-board205-planning-readiness').value.trim() || null,
    weather_note: document.getElementById('setup-board205-planning-weather').value.trim() || null,
    completion_point: document.getElementById('setup-board205-planning-completion').value.trim() || null,
    reusable_notes: document.getElementById('setup-board205-planning-reusable-notes')?.value.trim() || null
  };
}

function board205PlanningTaskState(task) {
  return {
    normal_crew_min: task?.normal_crew_min == null ? null : Number(task.normal_crew_min),
    normal_crew_max: task?.normal_crew_max == null ? null : Number(task.normal_crew_max),
    expected_duration_minutes: task?.expected_duration_minutes == null ? null : Number(task.expected_duration_minutes),
    effort_level: task?.effort_level || null,
    readiness_note: String(task?.readiness_note || '').trim() || null,
    weather_note: String(task?.weather_note || '').trim() || null,
    completion_point: String(task?.completion_point || '').trim() || null,
    reusable_notes: String(task?.reusable_notes || '').trim() || null
  };
}

function board205PlanningInfoDirty() {
  const sessionTaskId = setupBoard205State.editPlanningTaskId;
  const reusableTaskId = setupBoard205State.editPlanningReusableTaskId;
  const task = sessionTaskId
    ? board205Task(sessionTaskId)
    : (setupBoard205State.board.tasks || []).find(
        (row) => Number(row.setup_task_id) === Number(reusableTaskId)
      );
  if (!task) return false;
  return JSON.stringify(board205PlanningDraft()) !== JSON.stringify(board205PlanningTaskState(task));
}

async function board205PersistPlanningInfo({ closeDialog = true, announce = true } = {}) {
  const sessionTaskId = setupBoard205State.editPlanningTaskId;
  const reusableTaskId = setupBoard205State.editPlanningReusableTaskId;
  if (!sessionTaskId && !reusableTaskId) return false;

  const draft = board205PlanningDraft();
  // Validate before the guarded SQL PATCH, with the error at the field.
  const minInput = document.getElementById('setup-board205-planning-crew-min');
  const maxInput = document.getElementById('setup-board205-planning-crew-max');
  minInput?.setCustomValidity('');
  maxInput?.setCustomValidity('');
  if (draft.normal_crew_min != null && draft.normal_crew_max != null &&
      draft.normal_crew_min > draft.normal_crew_max) {
    const message = 'Crew maximum must be at least the minimum (' + draft.normal_crew_min + ').';
    maxInput?.setCustomValidity(message);
    maxInput?.reportValidity();
    setAlert(message + ' Your entries have not been discarded.', 'error');
    return false;
  }
  const missing = board205MissingEstimates(draft);
  if (missing.length) {
    setAlert(`Enter estimated ${missing.join(', ')}. A rough estimate is enough.`, 'error');
    return false;
  }

  try {
    setBusy(true);

    const reusablePlanning = board205HistoricalReviewMode() && reusableTaskId;
    if (reusablePlanning) {
      const current = taskById(reusableTaskId);
      if (!current) throw new Error('Reusable task is not available in the current Catalog.');

      await api(`api/setup/tasks/${reusableTaskId}`, commandOptions('PATCH', {
        task_name: current.task_name,
        stage_id: current.stage_id,
        task_action_type: current.task_action_type || 'WORK',
        display_order: current.display_order ?? 100,
        active_flag: Boolean(current.active_flag),
        normal_crew_min: draft.normal_crew_min,
        normal_crew_max: draft.normal_crew_max,
        expected_duration_minutes: draft.expected_duration_minutes,
        completion_point: draft.completion_point,
        readiness_note: draft.readiness_note,
        weather_note: draft.weather_note,
        reusable_notes: draft.reusable_notes,
        effort_level: draft.effort_level
      }));

      // Catalog estimates and effort now share the governed atomic Save.
      // Refresh the shared task cache before any drill-down so full detail
      // opens with the just-saved values and authoritative audit attribution.
      await reloadTasks(reusableTaskId);
      await board205Load();
      if (announce) setAlert('Reusable planning information updated.', 'ok');
    } else {
      await api(`api/setup/scheduling-board/season-tasks/${sessionTaskId}/planning-info`, commandOptions('PATCH', {
        ...draft
      }));
      await board205Load();
      if (announce) setAlert('Scheduling planning information updated.', 'ok');
    }

    if (closeDialog) {
      document.getElementById('setup-board205-planning-dialog')?.close();
    }
    return true;
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
    return false;
  } finally {
    setBusy(false);
  }
}

async function board205SubmitPlanningInfo(event) {
  event.preventDefault();
  await board205PersistPlanningInfo();
}

function board205OpenAnnualHoldDialog(task) {
  const dialog = document.getElementById('setup-board205-annual-hold-dialog');
  const form = document.getElementById('setup-board205-annual-hold-form');
  if (!task || !task.setup_session_task_id || !dialog || !form) return;

  setupBoard205State.editAnnualHoldTaskId = Number(task.setup_session_task_id);
  form.reset();
  document.getElementById('setup-board205-annual-hold-heading').textContent =
    `${appState.seasonYear} Annual Readiness — ${task.task_name}`;
  document.getElementById('setup-board205-annual-hold-state').value =
    task.readiness_state === 'NOT_READY' ? 'NOT_READY' : 'READY';
  document.getElementById('setup-board205-annual-hold-note').value = task.readiness_note || '';
  dialog.showModal();
}

async function board205SubmitAnnualHold(event) {
  event.preventDefault();
  const sessionTaskId = Number(setupBoard205State.editAnnualHoldTaskId || 0);
  if (!sessionTaskId) return;

  const state = document.getElementById('setup-board205-annual-hold-state').value;
  const readinessNote = document.getElementById('setup-board205-annual-hold-note').value.trim() || null;

  try {
    setBusy(true);
    await api(
      `api/setup/scheduling-board/season-tasks/${sessionTaskId}/annual-hold`,
      commandOptions('PATCH', {
        ready: state === 'READY',
        readiness_note: readinessNote
      })
    );
    document.getElementById('setup-board205-annual-hold-dialog')?.close();
    setupBoard205State.editAnnualHoldTaskId = null;
    await board205Load();
    setAlert(`${appState.seasonYear} annual readiness updated. Reusable Catalog knowledge was not changed.`, 'ok');
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}

async function board205CreateAnnualSession() {
  const year = Number(appState.seasonYear);
  if (!appState.access?.can_admin_setup || !Number.isInteger(year)) return;
  if (setupBoard205State.board.session) return;

  const activeCount = (appState.tasks || []).filter((task) => task.active_flag).length;
  const confirmed = window.confirm(
    `Create the real ${year} Setup Session now?\n\n`
    + `This seeds every active reusable Catalog task into ${year} exactly once`
    + (activeCount ? ` (currently ${activeCount} active reusable tasks).` : '.')
    + '\n\nAfter creation you can begin adding work days and scheduling. '
    + 'Normal planning remains editable; actual reported work becomes protected history.\n\n'
    + 'Create the annual Session?'
  );
  if (!confirmed) return;

  try {
    setBusy(true);
    const result = await api('api/setup/sessions', commandOptions('POST', {
      season_year: year,
      session_status: 'PLANNING'
    }));
    const seasonsPayload = await api('api/setup/seasons');
    appState.seasons = seasonsPayload.seasons || [];
    await loadSeason(year);
    await board205Load();
    const seeded = result.setup_session?.seeded_task_count;
    setAlert(
      `${year} Setup Session created${seeded == null ? '' : ` with ${seeded} reusable task(s)`}. You can start scheduling now.`,
      'ok'
    );
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}

function board205OpenAddTaskIntentDialog() {
  if (!setupBoard205State.board.session || !appState.access?.can_manage_setup) return;
  document.getElementById('setup-board205-add-intent-dialog')?.showModal();
}

async function board205ChooseReusableTask() {
  document.getElementById('setup-board205-add-intent-dialog')?.close();
  if (typeof navigateSetupView === 'function') {
    await navigateSetupView('library');
  } else {
    showView('library');
  }

  if (typeof acceptanceOpenAddTask === 'function') {
    acceptanceOpenAddTask(null, null);
  } else {
    document.getElementById('show-add-task')?.click();
  }
  setAlert(
    `Reusable task: this becomes permanent Catalog work and is automatically added to the open ${appState.seasonYear} Setup Session.`,
    'ok'
  );
}

function board205ChooseSeasonOnlyTask() {
  document.getElementById('setup-board205-add-intent-dialog')?.close();
  board205OpenSeasonTaskDialog();
}

async function board205DeleteSeasonTask() {
  const sessionTaskId = setupBoard205State.editSeasonTaskId;
  const task = board205Task(sessionTaskId);
  if (!task || task.task_origin !== 'SEASON_ONLY' || !appState.access?.can_manage_setup) return;

  const confirmed = window.confirm(
    `Delete "${task.task_name}" from ${appState.seasonYear}?\n\n`
    + 'This task is THIS SEASON ONLY. Planning-only day/crew assignments and prerequisite links will be removed with it.\n\n'
    + 'The database will refuse deletion if actual work/progress or execution evidence has been reported.\n\n'
    + 'Delete this season-only task?'
  );
  if (!confirmed) return;

  try {
    setBusy(true);
    await api(
      `api/setup/scheduling-board/season-tasks/${sessionTaskId}`,
      commandOptions('DELETE')
    );
    document.getElementById('setup-board205-season-dialog')?.close();
    setupBoard205State.editSeasonTaskId = null;
    await board205Load();
    setAlert('Unworked season-only Setup task deleted.', 'ok');
  } catch (error) {
    setAlert(error.message || error, 'error');
    window.alert(error.message || error);
  } finally {
    setBusy(false);
  }
}

function board205SyncSeasonTaskTypeHelp() {
  const type = document.getElementById('setup-board205-season-type');
  const help = document.getElementById('setup-board205-season-type-help');
  const gate = document.getElementById('setup-board205-season-gate');
  if (!type || !help || !gate) return;

  const actionType = String(type.value || 'WORK').toUpperCase();
  const isGate = actionType === 'GATE';
  const isWork = actionType === 'WORK';
  const workOrderSelected = Boolean(document.getElementById('setup-board205-season-work-order')?.value);

  gate.disabled = !(isGate || isWork) || !workOrderSelected;
  if (gate.disabled) gate.checked = false;

  if (isGate) {
    help.textContent = 'Wait / Gate is NOT scheduled to a crew or work day. Use it only when Setup must stop until an outside condition is satisfied. With a linked Work Order, checking the completion box makes that Work Order satisfy this gate.';
  } else if (isWork) {
    help.textContent = 'Setup Work is real crew work and is schedulable when prerequisites are complete. A linked Work Order may be context only, or check the completion box so finishing that Work Order also completes this Setup task and unblocks downstream work.';
  } else if (actionType === 'SUPPORT') {
    help.textContent = 'Support / Prep is schedulable enabling work around Setup, such as training, arranging rental equipment, or positioning support infrastructure. Locate Power & Network is Setup Work, not Support / Prep.';
  } else {
    help.textContent = 'Unload Container is a physical logistics task. Container movement/Pick List behavior is owned by the Setup logistics workflow.';
  }
}

function board205OpenSeasonTaskDialog(sessionTaskId = null) {
  const dialog = document.getElementById('setup-board205-season-dialog');
  const form = document.getElementById('setup-board205-season-form');
  if (!dialog || !form) return;
  form.reset();
  const inlineError = document.getElementById('setup-board205-season-error');
  if (inlineError) {
    inlineError.textContent = '';
    inlineError.hidden = true;
  }
  setupBoard205State.editSeasonTaskId = sessionTaskId;
  setupBoard205State.seasonPlacementOriginal = {
    prerequisiteId: null,
    downstreamId: null,
    extraPrerequisiteNames: [],
    extraDownstreamNames: []
  };
  board205PopulateDialogSelects();

  const heading = document.getElementById('setup-board205-season-heading');
  const chain = document.getElementById('setup-board205-season-chain');
  const deleteButton = document.getElementById('setup-board205-delete-season-task');
  if (deleteButton) deleteButton.hidden = sessionTaskId == null;
  chain.hidden = false;

  if (sessionTaskId == null) {
    heading.textContent = `Add ${appState.seasonYear} Season Task`;
    board205PopulateSeasonPlacementOptions();
    board205PopulateWorkOrderOptions();
  } else {
    const task = board205Task(sessionTaskId);
    if (!task || task.task_origin !== 'SEASON_ONLY') return;
    const placement = board205SeasonPlacementState(sessionTaskId);
    setupBoard205State.seasonPlacementOriginal = placement;

    heading.textContent = `Edit ${appState.seasonYear} Season Task`;
    document.getElementById('setup-board205-season-name').value = task.task_name || '';
    document.getElementById('setup-board205-season-stage').value = task.stage_id ?? '';
    board205PopulateScenes();
    document.getElementById('setup-board205-season-scene').value = task.lor_scene_id ?? '';
    document.getElementById('setup-board205-season-type').value = task.task_action_type || 'WORK';
    document.getElementById('setup-board205-season-work-order-search').value = '';
    board205PopulateWorkOrderOptions(task.linked_work_order_id ?? '');
    document.getElementById('setup-board205-season-gate').checked = Boolean(task.linked_work_order_gate);
    document.getElementById('setup-board205-season-crew-min').value = task.normal_crew_min ?? '';
    document.getElementById('setup-board205-season-crew-max').value = task.normal_crew_max ?? '';
    const total = Number(task.expected_duration_minutes || 0);
    document.getElementById('setup-board205-season-hours').value = total ? Math.floor(total / 60) : '';
    document.getElementById('setup-board205-season-minutes').value = total ? total % 60 : '';
    document.getElementById('setup-board205-season-effort').value = task.effort_level || '';
    document.getElementById('setup-board205-season-completion').value = task.completion_point || '';
    document.getElementById('setup-board205-season-readiness').value = task.readiness_note || '';
    document.getElementById('setup-board205-season-notes').value = task.annual_notes || '';
    board205PopulateSeasonPlacementOptions(placement.prerequisiteId, placement.downstreamId);
  }
  board205SyncSeasonTaskTypeHelp();
  dialog.showModal();
}

function board205SeasonMinutes() {
  const hours = Number(document.getElementById('setup-board205-season-hours').value || 0);
  const minutes = Number(document.getElementById('setup-board205-season-minutes').value || 0);
  if (hours < 0 || minutes < 0 || minutes > 59) {
    throw new Error('Expected Minutes must be between 0 and 59.');
  }
  const total = (hours * 60) + minutes;
  return total > 0 ? total : null;
}

async function board205SubmitSeasonTask(event) {
  event.preventDefault();
  const sessionTaskId = setupBoard205State.editSeasonTaskId;
  const taskName = document.getElementById('setup-board205-season-name').value.trim();
  const stageId = nullableInteger(document.getElementById('setup-board205-season-stage').value);
  const sceneId = nullableInteger(document.getElementById('setup-board205-season-scene').value);
  const workOrderId = nullableInteger(document.getElementById('setup-board205-season-work-order').value);
  const actionType = document.getElementById('setup-board205-season-type').value;
  const prior = nullableInteger(document.getElementById('setup-board205-season-prereq').value);
  const downstream = nullableInteger(document.getElementById('setup-board205-season-downstream').value);
  const currentTask = sessionTaskId == null ? null : board205Task(sessionTaskId);

  try {
    const duration = board205SeasonMinutes();
    const plannedOrder = board205SeasonPlannedOrder(prior, downstream, currentTask);

    const payload = {
      season_year: Number(appState.seasonYear),
      task_name: taskName,
      stage_id: stageId,
      lor_scene_id: sceneId,
      task_action_type: actionType,
      planned_order: plannedOrder,
      normal_crew_min: nullableInteger(document.getElementById('setup-board205-season-crew-min').value),
      normal_crew_max: nullableInteger(document.getElementById('setup-board205-season-crew-max').value),
      expected_duration_minutes: duration,
      effort_level: document.getElementById('setup-board205-season-effort').value || null,
      completion_point: document.getElementById('setup-board205-season-completion').value.trim() || null,
      readiness_note: document.getElementById('setup-board205-season-readiness').value.trim() || null,
      linked_work_order_id: workOrderId,
      linked_work_order_gate:
        ['WORK', 'GATE'].includes(actionType)
        && document.getElementById('setup-board205-season-gate').checked,
      annual_notes: document.getElementById('setup-board205-season-notes').value.trim() || null,
      previous_prerequisite_setup_session_task_id:
        setupBoard205State.seasonPlacementOriginal.prerequisiteId,
      prerequisite_setup_session_task_id: prior,
      previous_downstream_setup_session_task_id:
        setupBoard205State.seasonPlacementOriginal.downstreamId,
      downstream_setup_session_task_id: downstream
    };

    const inlineError = document.getElementById('setup-board205-season-error');
    if (inlineError) {
      inlineError.textContent = '';
      inlineError.hidden = true;
    }

    setBusy(true);
    if (sessionTaskId == null) {
      const result = await api('api/setup/scheduling-board/season-tasks', commandOptions('POST', payload));
      const createdId = Number(result.season_task?.setup_session_task_id || 0);
      if (!createdId) throw new Error('Season-only Setup task identity was not returned.');
    } else {
      await api(
        `api/setup/scheduling-board/season-tasks/${sessionTaskId}`,
        commandOptions('PATCH', payload)
      );
    }

    document.getElementById('setup-board205-season-dialog').close();
    await board205Load();
    setAlert(
      sessionTaskId == null
        ? 'Season-only Setup task added and placed in the annual plan.'
        : 'Season-only Setup task and annual placement updated.',
      'ok'
    );
  } catch (error) {
    const message = error.message || String(error);
    setAlert(message, 'error');
    const inlineError = document.getElementById('setup-board205-season-error');
    if (inlineError) {
      inlineError.textContent = message;
      inlineError.hidden = false;
    }
  } finally {
    setBusy(false);
  }
}

function board205InstallView() {
  const view = document.getElementById('schedule-view');
  if (!view || document.getElementById('setup-board205-root')) return;

  view.innerHTML = `
    <div id="setup-board205-root" class="setup-board205-shell">
      <div id="setup-board205-no-session" class="card" hidden>
        <strong>No annual Setup Session exists for this season.</strong>
        <p class="muted">The reusable Catalog is ready. A Setup Administrator can create the real annual Session here; creation seeds every active reusable task once and does not schedule any work by itself.</p>
        <div class="action-row">
          <button id="setup-board205-create-session" type="button" class="admin-only" hidden>Create Setup Session</button>
        </div>
      </div>

      <div id="setup-board205-pane-navigation" class="setup-board205-pane-navigation" role="group" aria-label="Scheduling workspace" hidden>
        <button type="button" data-board205-pane="board" aria-controls="setup-board205-right" aria-pressed="true">Scheduling Board</button>
        <button type="button" data-board205-pane="tasks" aria-controls="setup-board205-backlog" aria-pressed="false">Find Tasks</button>
      </div>
      <div id="setup-board205-workspace" class="setup-board205-main" data-tablet-pane="board">
        <section id="setup-board205-backlog" class="card setup-board205-backlog">
          <div class="eyebrow">Current reusable Catalog</div>
          <h3 id="setup-board205-finder-title">Current Reusable Task Finder</h3>
          <div id="setup-board205-historical-note" class="notice" hidden>
            <strong>Pre-2026 planning — current reusable Catalog.</strong>
            Use the current reusable tasks to review crew guidance, expected time, readiness, notes, and plan order. The 2025 construction marker does not define this task list or current planning state. Work days, crews, and assignments remain disabled until the real annual Session is created.
          </div>
          <div id="setup-board205-filters" class="setup-board205-filters setup-board205-finder">
            <div class="setup-board205-primary-filters">
              <label>Stage / area<select id="setup-board205-stage-filter"><option value="">All Stages / areas</option></select></label>
              <label>Sort<select id="setup-board205-sort">
                <option value="PLAN">Plan order</option>
                <option value="STAGE">Stage / Scene</option>
                <option value="NAME">Task name</option>
                <option value="STATUS">Status</option>
                <option value="DURATION">Expected duration</option>
                <option value="CREW">Minimum crew</option>
              </select></label>
            </div>
            <label id="setup-board205-scene-label" hidden>Scene / scope<select id="setup-board205-scene-filter" disabled><option value="">All scope details</option></select></label>
            <label class="setup-board205-search">Task name<input id="setup-board205-task-search" type="search" placeholder="e.g. locate"></label>
            <label class="setup-board205-blocking-toggle"><input id="setup-board205-blocking-toggle" type="checkbox" checked> Blocking ON</label>
            
            <button id="setup-board205-filter-density" type="button" class="small secondary" aria-expanded="true">Compact filters</button>
            <div class="setup-board205-blocking-help">ON hides tasks whose hard predecessor is incomplete. A Work Order gate task itself stays visible; the task after it remains hard-blocked until the Work Order clears. Readiness stays a soft blocker; use Ready only when you want to temporarily hide NOT READY work.</div>
            <div class="setup-board205-secondary-filters">
            <fieldset class="setup-board205-status-filter">
              <legend>Status / readiness shown when Task name is blank</legend>
              <label><input id="setup-board205-status-ready" type="checkbox" checked> Ready / needs continuation</label>
              <label><input id="setup-board205-status-scheduled" type="checkbox"> Scheduled</label>
              <label><input id="setup-board205-ready-only" type="checkbox"> Ready only</label>
              <label><input id="setup-board205-status-complete" type="checkbox"> Complete</label>
            </fieldset>
            <label class="setup-board205-numeric-filter">Time
              <span><select id="setup-board205-time-op" aria-label="Time comparator"><option value="LTE">≤</option><option value="GTE">≥</option></select><input id="setup-board205-time-filter" type="number" min="0" step="0.25" placeholder="Any" aria-label="Time hours"></span>
            </label>
            <label class="setup-board205-numeric-filter">Min crew
              <span><select id="setup-board205-crew-op" aria-label="Crew comparator"><option value="LTE">≤</option><option value="GTE">≥</option></select><input id="setup-board205-crew-filter" type="number" min="1" step="1" placeholder="Any" aria-label="Minimum crew"></span>
            </label>
            <label>Effort<select id="setup-board205-effort-filter">
              <option value="">Any</option>
              <option value="LIGHT">Light</option>
              <option value="MODERATE">Moderate</option>
              <option value="HEAVY">Heavy</option>
            </select></label>
            </div>
          </div>
          <div class="setup-board205-finder-report-row">
            <div id="setup-board205-finder-summary" class="muted"></div>
            <button id="setup-board205-print-schedulable" type="button" class="small secondary">Print Schedulable Tasks</button>
          </div>
          <div id="setup-board205-queue" class="setup-board205-queue"></div>
        </section>

        <div id="setup-board205-right" class="setup-board205-right">
          <section class="card setup-board205-planning-header">
            <div class="setup-board205-toolbar">
              <div class="setup-board205-title">
                <div class="eyebrow">Rolling annual dispatch · historical learning</div>
                <h2>Setup Scheduling Board</h2>
              </div>
              <div class="setup-board205-toolbar-actions">
                <button id="setup-board205-add-season-task" type="button" class="manager-only">Add Task</button>
              </div>
            </div>
            <div id="setup-board205-kpis" class="setup-board205-kpis" aria-live="polite"></div>
            <div id="setup-board205-milestones"></div>
            <div class="setup-board205-dispatch-controls">
              <form id="setup-board205-day-form" class="setup-board205-day-form" hidden>
                <div class="setup-board205-work-day-collapsed">
                  <button id="setup-board205-toggle-work-days" type="button" class="small" aria-expanded="false">+ Add Work Days</button>
                </div>
                <div id="setup-board205-work-day-picker-body" class="setup-board205-work-day-picker" hidden>
                  <div class="setup-board205-work-day-picker-copy">
                    <strong>Add Work Days</strong>
                    <span class="setup-board205-auto-day-note">Tap dates to select or deselect them. Existing Work Days are disabled. Setup Day # is assigned automatically in chronological order.</span>
                  </div>
                  <div id="setup-board205-work-day-calendar" class="setup-board205-work-day-calendar" aria-label="Select Work Day dates"></div>
                  <div id="setup-board205-work-day-selection" class="muted" aria-live="polite"></div>
                  <label class="setup-board205-volunteer-note">Volunteer / capacity note<input id="setup-board205-volunteer-note" type="text" placeholder="Optional; applied to all selected dates"></label>
                  <div class="setup-board205-work-day-actions">
                    <button id="setup-board205-add-work-days" type="submit" disabled>Add Selected Work Days</button>
                    <button id="setup-board205-cancel-work-days" type="button" class="secondary">Cancel</button>
                  </div>
                </div>
              </form>
              <button id="setup-board205-historical-day" type="button" class="small secondary manager-only" hidden>Historical Day…</button>


              <div class="setup-board205-day-filters" aria-label="Day view">
                <strong>Day view</strong>
                <label><input id="setup-board205-show-unfinished-days" type="checkbox" checked> Days needing reports</label>
                <label><input id="setup-board205-show-completed-days" type="checkbox"> Completed / reported days</label>
                <label><input id="setup-board205-show-empty-days" type="checkbox" checked> Empty</label>
                <label><input id="setup-board205-show-reported-tasks" type="checkbox"> Show completed / reported task cards</label>
              </div>

              <span id="setup-board205-selection-count" class="setup-board205-selection-count" hidden></span>
              <button id="setup-board205-print" type="button" class="small">Print Schedule</button>
            </div>
          </section>

          <section id="setup-board205-board-pane" class="card setup-board205-board">
            <div class="setup-board205-board-heading">
              <div class="setup-board205-board-title-row">
                <h3>Rolling Work Days</h3>
                <strong id="setup-board205-current-day" class="setup-board205-current-day" aria-label="Current Setup Day">Setup Day · Loading</strong>
              <div class="setup-board205-scheduled-search">
                <label for="setup-board205-scheduled-search">Find scheduled task</label>
                <input id="setup-board205-scheduled-search" type="search" autocomplete="off" placeholder="Stage, task name, or Captain">
                <div id="setup-board205-scheduled-search-results" class="setup-board205-scheduled-search-results" aria-live="polite"></div>
              </div>

              </div>
            </div>
            <div id="setup-board205-days" class="setup-board205-days"></div>
          </section>
        </div>
      </div>
    </div>

    <dialog id="setup-board205-historical-day-dialog" class="setup-board205-dialog">
      <form id="setup-board205-historical-day-form">
        <h3>Add Historical Work Day</h3>
        <p class="muted">Manager correction only. Use + Add Work Days for today or future dates. Use this when a real past Setup date was omitted or needs to be restored for correction.</p>
        <label>Past work date<input id="setup-board205-historical-day-date" type="date" required></label>
        <label>Correction note <span class="muted">(optional)</span><textarea id="setup-board205-historical-day-note" rows="3" placeholder="e.g. Restored to record why the day was removed"></textarea></label>
        <menu><button type="button" class="secondary setup-board205-dialog-cancel">Cancel</button><button type="submit">Add Historical Day</button></menu>
      </form>
    </dialog>

    <dialog id="setup-board205-schedule-dialog" class="setup-board205-dialog">
      <form id="setup-board205-schedule-dialog-form">
        <h3 id="setup-board205-schedule-heading">Schedule Annual Task</h3>
        <p id="setup-board205-schedule-task-name"></p>
        <p id="setup-board205-schedule-error" role="alert" hidden></p>
        <fieldset id="setup-board205-schedule-planning" hidden>
          <legend>Planning information needed</legend>
          <p>Complete these estimates, then save the assignment. Your day and crew selections stay below.</p>
          <div class="setup-board205-form-grid">
            <label>Normal crew minimum<input id="setup-board205-schedule-plan-min" type="number" min="1" step="1" required></label>
            <label>Normal crew maximum<input id="setup-board205-schedule-plan-max" type="number" min="1" step="1"></label>
            <label>Expected duration (minutes)<input id="setup-board205-schedule-plan-minutes" type="number" min="1" step="1" required></label>
            <label>Physical effort<select id="setup-board205-schedule-plan-effort" required><option value="">Choose physical effort</option><option value="LIGHT">Light</option><option value="MODERATE">Moderate</option><option value="HEAVY">Heavy</option></select></label>
          </div>
        </fieldset>
        <p id="setup-board205-schedule-original" class="muted" hidden></p>
        <div id="setup-board205-schedule-no-work-row" hidden>
          <label><input id="setup-board205-schedule-no-work" type="checkbox"><span>No work was performed on this assignment. Move it instead of reporting work.</span></label>
          <button type="button" class="secondary" id="setup-board205-schedule-report-existing">Report Work / review report</button>
        </div>
        <div id="setup-board205-schedule-existing" role="status" hidden></div>
        <div class="setup-board205-form-grid">
          <label>Setup Day<select id="setup-board205-schedule-day" required></select></label>
          <label>Work period<select id="setup-board205-schedule-shift"><option value="MORNING">Morning</option><option value="AFTERNOON">Afternoon</option></select></label>
          <label>Crew<select id="setup-board205-schedule-crew" required></select></label>
          <label id="setup-board205-schedule-captain-row" hidden>Captain<select id="setup-board205-schedule-captain" disabled></select><span class="muted">Adds this Captain to the selected day when you save. </span></label>
        </div>
        <label>Crew size<input id="setup-board205-schedule-size" type="number" min="1" step="1" placeholder="Unknown"><span id="setup-board205-schedule-size-note" class="muted"></span></label>
        <menu><button type="button" class="secondary setup-board205-dialog-cancel">Cancel</button><button id="setup-board205-schedule-save" type="submit">Save Assignment</button></menu>
      </form>
    </dialog>

    <dialog id="setup-board205-planning-dialog" class="setup-board205-dialog">
      <form id="setup-board205-planning-form">
        <h3 id="setup-board205-planning-heading">Edit Planning Info</h3>
        <p id="setup-board205-planning-origin" class="muted"></p><p class="muted">Crew minimum cannot exceed maximum. Open Full Reusable Task to review these estimates in the Catalog editor without automatically saving them.</p>
        <div class="setup-board205-form-grid">
          <label>Crew min<input id="setup-board205-planning-crew-min" type="number" min="0"></label>
          <label>Crew max<input id="setup-board205-planning-crew-max" type="number" min="0"></label>
          <label>Expected hours<input id="setup-board205-planning-hours" type="number" min="0" step="1"></label>
          <label>Expected minutes<input id="setup-board205-planning-minutes" type="number" min="0" max="59" step="1"></label>
          <label>Effort<select id="setup-board205-planning-effort"><option value="">Not reviewed</option><option value="LIGHT">Light</option><option value="MODERATE">Moderate</option><option value="HEAVY">Heavy</option></select></label>
        </div>
        <label>Readiness condition<textarea id="setup-board205-planning-readiness" rows="2"></textarea></label>
        <label>Weather note<textarea id="setup-board205-planning-weather" rows="2"></textarea></label>
        <label>Complete when<textarea id="setup-board205-planning-completion" rows="2"></textarea></label>
        <label id="setup-board205-planning-reusable-notes-row">Reusable notes<textarea id="setup-board205-planning-reusable-notes" rows="4"></textarea></label>
        <menu><button id="setup-board205-open-full-reusable" type="button" class="secondary" hidden>Open Full Reusable Task</button><button type="button" class="secondary setup-board205-dialog-cancel">Cancel</button><button type="submit">Save Planning Info</button></menu>
      </form>
    </dialog>

    <dialog id="setup-board205-annual-hold-dialog" class="setup-board205-dialog">
      <form id="setup-board205-annual-hold-form">
        <h3 id="setup-board205-annual-hold-heading">Annual Readiness</h3>
        <p class="muted"><strong>THIS SEASON ONLY.</strong> This changes the selected annual Setup task's readiness/hold state and reason. It does not change reusable Catalog readiness knowledge.</p>
        <label>Annual readiness
          <select id="setup-board205-annual-hold-state">
            <option value="READY">Ready</option>
            <option value="NOT_READY">Not Ready / Hold</option>
          </select>
        </label>
        <label>Annual reason / hold note<textarea id="setup-board205-annual-hold-note" rows="4" placeholder="e.g. 2026 road/site work expected through approximately Oct 9"></textarea></label>
        <menu><button type="button" class="secondary setup-board205-dialog-cancel">Cancel</button><button type="submit">Save Annual Readiness</button></menu>
      </form>
    </dialog>

    <dialog id="setup-board205-add-intent-dialog" class="setup-board205-dialog">
      <form method="dialog">
        <h3>What kind of task is this?</h3>
        <p class="muted">Choose deliberately. There is no default because these choices have different long-term meaning.</p>
        <div class="setup-board205-choice-stack">
          <button id="setup-board205-add-reusable" type="button">
            Reusable Setup Task — every year
          </button>
          <p class="muted">Creates permanent reusable Catalog work and automatically adds it to the open annual Session.</p>
          <button id="setup-board205-add-season-only" type="button" class="secondary">
            Season Task Only — this season
          </button>
          <p class="muted">Creates annual work only. It does not enter the Reusable Setup Task Catalog.</p>
        </div>
        <menu><button type="button" class="secondary setup-board205-dialog-cancel">Cancel</button></menu>
      </form>
    </dialog>

    <dialog id="setup-board205-season-dialog" class="setup-board205-dialog">
      <form id="setup-board205-season-form">
        <h3 id="setup-board205-season-heading">Add Season Task</h3>
        <p class="muted"><strong>THIS SEASON ONLY.</strong> This work belongs only to the annual Setup Session and does not enter the Reusable Setup Task Catalog.</p>
        <label>Task name<input id="setup-board205-season-name" type="text" required></label>
        <div class="setup-board205-form-grid">
          <label>Stage<select id="setup-board205-season-stage"></select></label>
          <label>Scene<select id="setup-board205-season-scene"></select></label>
          <label>Type<select id="setup-board205-season-type"><option value="WORK">Setup Work — schedulable</option><option value="GATE">Wait / Gate — not schedulable</option><option value="SUPPORT">Support / Prep</option><option value="UNLOAD_CONTAINER">Unload Container</option></select></label>
          <div id="setup-board205-season-type-help" class="setup-board205-placement-help"></div>
          <div class="setup-board205-work-order-picker">
            <div class="setup-board205-work-order-search-block">
              <label>Find open Work Order<input id="setup-board205-season-work-order-search" type="search" placeholder="WO # or problem text" autocomplete="off"></label>
              <div id="setup-board205-season-work-order-results" class="setup-board205-work-order-results" aria-live="polite"></div>
            </div>
            <label>Selected Work Order<select id="setup-board205-season-work-order"><option value="">No Work Order</option></select></label>
            <button id="setup-board205-season-work-order-clear" type="button" class="small secondary">Clear Work Order</button>
          </div>
          <label class="checkbox-label"><input id="setup-board205-season-gate" type="checkbox"> Linked Work Order completion completes/satisfies this Setup item</label>
          <span></span>
          <div id="setup-board205-season-chain" class="setup-board205-form-grid setup-board205-placement-grid">
            <label>This task happens after <span class="muted">(optional)</span><select id="setup-board205-season-prereq"></select></label>
            <label>This task must happen before <span class="muted">(optional)</span><select id="setup-board205-season-downstream"></select></label>
            <p class="muted setup-board205-placement-help">Use one side when that is enough. Use both only when this task must happen between two specific Setup steps.</p>
          </div>
          <div id="setup-board205-season-placement-note" class="muted" hidden></div>
          <label>Crew min<input id="setup-board205-season-crew-min" type="number" min="0"></label>
          <label>Crew max<input id="setup-board205-season-crew-max" type="number" min="0"></label>
          <label>Expected hours<input id="setup-board205-season-hours" type="number" min="0"></label>
          <label>Expected minutes<input id="setup-board205-season-minutes" type="number" min="0" max="59"></label>
          <label>Effort<select id="setup-board205-season-effort"><option value="">Not reviewed</option><option value="LIGHT">Light</option><option value="MODERATE">Moderate</option><option value="HEAVY">Heavy</option></select></label>
        </div>
        <label>Completion point<textarea id="setup-board205-season-completion" rows="2"></textarea></label>
        <label>Readiness / hold note<textarea id="setup-board205-season-readiness" rows="2"></textarea></label>
        <label>Annual notes<textarea id="setup-board205-season-notes" rows="3"></textarea></label>
        <div id="setup-board205-season-error" class="notice" data-state="error" role="alert" hidden></div>
        <menu><button id="setup-board205-delete-season-task" type="button" class="danger" hidden>Delete Season Task</button><button type="button" class="secondary setup-board205-dialog-cancel">Cancel</button><button type="submit">Save Season Task</button></menu>
      </form>
    </dialog>
  `;

  document.querySelectorAll('[data-board205-pane]').forEach((button) => {
    button.addEventListener('click', () => board205SetTabletPane(button.dataset.board205Pane));
  });

  document.getElementById('setup-board205-filter-density')?.addEventListener('click', () => {
    setupBoard205State.finderCompact = !Boolean(setupBoard205State.finderCompact);
    board205ApplyFinderCompact();
  });

  document.getElementById('setup-board205-season-type')?.addEventListener('change', board205SyncSeasonTaskTypeHelp);
  document.getElementById('setup-board205-season-work-order-search')?.addEventListener('input', () => {
    board205PopulateWorkOrderOptions();
  });
  document.getElementById('setup-board205-season-work-order-results')?.addEventListener('click', (event) => {
    const button = event.target?.closest?.('.setup-board205-work-order-result');
    if (!button) return;
    const workOrderId = String(button.dataset.workOrderId || '');
    const search = document.getElementById('setup-board205-season-work-order-search');
    if (search) search.value = '';
    board205PopulateWorkOrderOptions(workOrderId);
    board205SyncSeasonTaskTypeHelp();
  });
  document.getElementById('setup-board205-season-work-order-clear')?.addEventListener('click', () => {
    const search = document.getElementById('setup-board205-season-work-order-search');
    const select = document.getElementById('setup-board205-season-work-order');
    if (search) search.value = '';
    if (select) select.value = '';
    board205PopulateWorkOrderOptions('');
    board205SyncSeasonTaskTypeHelp();
  });

  const finderFilters = document.getElementById('setup-board205-filters');
  finderFilters?.addEventListener('change', (event) => {
    const control = event.target?.closest?.('input,select');
    if (!control || !finderFilters.contains(control)) return;
    if (control.id === 'setup-board205-stage-filter') board205SyncFinderSceneOptions();
    if (control.id === 'setup-board205-blocking-toggle') {
      const label = control.closest('label');
      if (label) {
        label.lastChild.textContent = control.checked ? ' Blocking ON' : ' Blocking OFF';
      }
    }
    board205RenderQueue();
  });
  finderFilters?.addEventListener('input', (event) => {
    const control = event.target?.closest?.('input');
    if (!control || !finderFilters.contains(control)) return;
    if (control.type === 'search' || control.type === 'number') board205RenderQueue();
  });
  document.getElementById('setup-board205-day-form').addEventListener('submit', board205AddWorkDay);
  document.getElementById('setup-board205-historical-day')?.addEventListener('click', board205OpenHistoricalDayCorrection);
  document.getElementById('setup-board205-historical-day-form')?.addEventListener('submit', board205SubmitHistoricalDayCorrection);
  document.getElementById('setup-board205-toggle-work-days')?.addEventListener('click', () => {
    setupBoard205State.workDayPickerExpanded = !setupBoard205State.workDayPickerExpanded;
    board205ApplyWorkDayPickerExpanded();
  });
  document.getElementById('setup-board205-cancel-work-days')?.addEventListener('click', () => {
    setupBoard205State.workDaySelection.clear();
    document.getElementById('setup-board205-day-form')?.reset();
    setupBoard205State.workDayPickerExpanded = false;
    board205RenderWorkDayCalendar();
  });
  document.querySelectorAll('.setup-board205-day-filters input').forEach((control) => {
    control.addEventListener('change', board205RenderBoard);
  });
  const scheduledSearch = document.getElementById('setup-board205-scheduled-search');
  const openScheduledSearch = () => {
    setupBoard205State.scheduledSearchOpen = true;
    board205RenderScheduledSearch();
  };
  scheduledSearch?.addEventListener('input', openScheduledSearch);
  scheduledSearch?.addEventListener('click', openScheduledSearch);
  scheduledSearch?.addEventListener('focus', openScheduledSearch);
  // Dismiss when leaving search, without clearing the operator's query.
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.setup-board205-scheduled-search')) {
      board205CollapseScheduledSearchResults();
    }
  });
  scheduledSearch?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      board205CollapseScheduledSearchResults();
      return;
    }
    if (event.key !== 'Enter') return;
    const first = board205ScheduledSearchMatches()[0];
    if (!first) return;
    event.preventDefault();
    board205CollapseScheduledSearchResults();
    board205RevealScheduledAssignment(first);
  });
  document.getElementById('schedule-view').querySelectorAll('.setup-board205-backlog, .setup-board205-right').forEach((pane) => {
    pane.addEventListener('dragover', (event) => board205AutoScrollPane(pane, event), true);
  });
  document.getElementById('setup-board205-print')?.addEventListener('click', () => window.print());
  document.getElementById('setup-board205-print-schedulable')?.addEventListener('click', board205PrintSchedulableTasks);
  document.getElementById('setup-board205-add-season-task').addEventListener('click', board205OpenAddTaskIntentDialog);
  document.getElementById('setup-board205-create-session')?.addEventListener('click', board205CreateAnnualSession);
  document.getElementById('setup-board205-add-reusable')?.addEventListener('click', () => { void board205ChooseReusableTask(); });
  document.getElementById('setup-board205-add-season-only')?.addEventListener('click', board205ChooseSeasonOnlyTask);
  document.getElementById('setup-board205-delete-season-task')?.addEventListener('click', () => { void board205DeleteSeasonTask(); });
  document.getElementById('setup-board205-schedule-report-existing')?.addEventListener('click', async () => {
    const target = setupBoard205State.scheduleTarget;
    if (target?.kind !== 'assignment') return;
    document.getElementById('setup-board205-schedule-dialog').close();
    try { await setup205OpenManagerRecord('report', Number(target.id)); }
    catch (error) { setAlert(error.message || error, 'error'); }
  });
  document.getElementById('setup-board205-schedule-dialog-form').addEventListener('submit', board205SubmitScheduleDialog);
  document.getElementById('setup-board205-schedule-crew').addEventListener('change', board205ScheduleCaptainVisibility);
  document.getElementById('setup-board205-schedule-shift').addEventListener('change', board205ScheduleCaptainVisibility);
  document.getElementById('setup-board205-schedule-captain').addEventListener('change', board205ScheduleCaptainVisibility);
  document.getElementById('setup-board205-schedule-day').addEventListener('change', (event) => {
    board205PopulateCrewSelect(Number(event.currentTarget.value || 0));
  });
  document.getElementById('setup-board205-planning-form').addEventListener('submit', board205SubmitPlanningInfo);
  document.getElementById('setup-board205-annual-hold-form').addEventListener('submit', board205SubmitAnnualHold);
  document.getElementById('setup-board205-open-full-reusable')?.addEventListener('click', () => {
    void (async () => {
      const reusableTaskId = setupBoard205State.editPlanningReusableTaskId;
      if (!reusableTaskId) return;
      // This is navigation, NOT Save Planning Info. Transfer unsaved draft
      // values into the actual Catalog editor, where the Manager can review
      // and correct crew range before deliberately pressing Save.
      const draft = board205PlanningInfoDirty() ? board205PlanningDraft() : null;
      const ok = typeof setupNavigateToReusableTaskFromFinder === 'function'
        ? await setupNavigateToReusableTaskFromFinder(reusableTaskId)
        : (showView('review'), selectTask(reusableTaskId), true);
      if (ok === false) return;
      document.getElementById('setup-board205-planning-dialog')?.close();
      if (draft) {
        const fields = {
          'edit-crew-min': draft.normal_crew_min,
          'edit-crew-max': draft.normal_crew_max,
          'edit-duration-hours': draft.expected_duration_minutes == null ? null : Math.floor(draft.expected_duration_minutes / 60),
          'edit-duration-minute-remainder': draft.expected_duration_minutes == null ? null : draft.expected_duration_minutes % 60,
          'edit-effort-level': draft.effort_level,
          'edit-completion': draft.completion_point,
          'edit-readiness': draft.readiness_note,
          'edit-weather': draft.weather_note,
          'edit-reusable-notes': draft.reusable_notes
        };
        for (const [id,value] of Object.entries(fields)) {
          const input = document.getElementById(id);
          if (!input) continue;
          input.value = value == null ? '' : String(value);
          input.dispatchEvent(new Event('input', {bubbles:true}));
        }
        setAlert('Unsaved planning entries transferred to the full Reusable Task editor. Review the crew range, then Save Reusable Task.', 'error');
      }
    })().catch(error => setAlert('Unable to open Reusable Task: ' + (error.message || error), 'error'));
  });
  document.getElementById('setup-board205-season-form').addEventListener('submit', board205SubmitSeasonTask);
  document.getElementById('setup-board205-season-stage').addEventListener('change', () => {
    board205PopulateScenes();
    board205PopulateSeasonPlacementOptions();
  });
  view.querySelectorAll('.setup-board205-dialog-cancel').forEach((button) => {
    button.addEventListener('click', () => button.closest('dialog')?.close());
  });
}

const board205PriorLoadSeason = loadSeason;
loadSeason = async function loadSeasonWithSchedulingBoard(year) {
  await board205PriorLoadSeason(year);
  const current = currentSetupViewName();
  if (current === 'td-board' || current === 'td-catalog') await board205LoadTakedown(current);
  if (document.getElementById('schedule-view')?.classList.contains('active-view')) {
    await board205Load();
  }
};

board205InstallView();
if (document.getElementById('schedule-view')?.classList.contains('active-view')) {
  void board205Load();
}


// #423: use #205 navigation, API, shift controls and card styling. Takedown IDs
// never enter Setup's drag, assignment or completion handlers.
let tdRequest = 0;
let tdStage = '';
async function board205LoadTakedown(view, restore=false, committedBoard=null, savedMessage='') {
  const root = document.getElementById(view + '-view');
  const year = Number(appState.seasonYear);
  const token = ++tdRequest;
  const endpoint = 'api/setup/scheduling-board/takedown';
  const catalog = view === 'td-catalog';
  const esc = board205Esc;
  const current = () => token === tdRequest && year === Number(appState.seasonYear)
    && root.classList.contains('active-view');
  const prior=restore && !catalog ? {
    board:root.querySelector('.setup-board205-board').scrollTop,
    queue:root.querySelector('.setup-board205-backlog').scrollTop,
    pane:root.querySelector('[data-tablet-pane]').dataset.tabletPane,
    sort:root.querySelector('[data-sort]').value,empty:root.querySelector('[data-empty]').checked,
    find:root.querySelector('[data-find]').value,query:root.querySelector('[data-query]').value,
    workType:root.querySelector('[data-td-work-type]')?.value||'CREW'
  }:null;
  if(!prior) root.textContent = 'Loading Takedown planning…';
  let data;
  try {
    data = committedBoard || (await api(endpoint + '?season_year=' + year + (catalog && appState.access?.can_manage_setup?'&catalog=1':''),{cache:'no-store'})).board;
  } catch (error) {
    if (current()) {
      root.textContent = (savedMessage?'Work saved; board refresh failed. ':'Takedown planning unavailable. ') + error.message+' ';
      const retry=document.createElement('button');
      retry.type='button';retry.textContent='Refresh board';retry.onclick=()=>board205LoadTakedown(view);
      root.append(retry);
    }
    return;
  }
  if (!current()) return;
  const writable = appState.access?.can_manage_setup && data.session &&
    !['COMPLETE','HISTORICAL_VERIFICATION'].includes(data.session.session_status);
  const button = (action, title, id = '') =>
    `<button type="button" class="small ${['CLEAR','COLLAPSE','EXPAND','HERE'].includes(action)||id && action!=='EDIT'?'secondary':''}" data-td="${action}" data-key="${id}">${title}</button>`;
  const captain = id => data.captains.find(c => c.person_id === id)?.display_name ||
    data.tasks.find(t=>t.scheduled && t.captain_person_id===id)?.captain_display_name ||
    (Number(id)?'Person '+id:'Captain TBD');
  // Retain a prior selection only on its own scheduled task.
  const captainChoices=t=>{
    const id=t.scheduled?t.captain_person_id:null;
    const retained=id && !data.captains.some(c=>c.person_id===id)
      ? `<option value="${id}" selected>${esc(captain(id))} (existing)</option>` : '';
    return retained+options(data.captains,'person_id','display_name',id);
  };
  const options = (rows,id,name,selected) => rows.map(r =>
    `<option value="${r[id]}" ${String(selected) === String(r[id]) ? 'selected' : ''}>${esc(r[name])}</option>`).join('');
  // Use the Setup catalog and #205 grid classes, keeping annual commands scoped to Takedown.
  const stagePicker = `<label>Stage / area<select data-stage><option value="">All Stages / areas</option>
    ${options(data.stages,'stage_id','stage_name',tdStage)}</select></label>`;
  const searchBox = `<input data-query type="search" placeholder="Stage, Task ID, task name, or Captain">`;
  const print = button('PRINT',catalog?'Print Planning Summary…':'Print Schedule');
  const header = `<div class="section-title"><div><div class="eyebrow">${catalog?'Permanent reusable Takedown knowledge':'Rolling annual dispatch · '+year+' show'}</div>
    <h2>${catalog?'Reusable Takedown Task Catalog':'Takedown Scheduling Board'}</h2></div>
    ${catalog && writable?button('CREATE','Add Task'):''}${print}
    ${catalog?button('EXPAND','Expand All')+button('COLLAPSE','Collapse All'):''}</div>`;
  root.innerHTML = `<div class="td-planning">
    ${catalog ? `<div class="card section-title"><label>Find task or Stage${searchBox}</label>${button('CLEAR','Clear')}</div>
    <section class="card">${header}<div class="setup-board205-actions">${stagePicker}
    ${writable ? button('NETWORK_ALL','Add network work for every Stage') + button('CONTROLLERS','Add controller work') + button('PAIR','Add cords + panels') : ''}
    ${button('SWITCH','Schedule work')}${button('REFRESH','Refresh')}</div>
    <p class="hint" role="status" data-summary></p>
    ${writable?`<div class="next-predecessor-drag-hint">
      <div><strong>Reorder</strong> · Drag before another task, drop below the list to put it last, or use ↑ and ↓.</div>
      <div data-td-shortcuts><strong>Set a prerequisite</strong> · <kbd>Ctrl</kbd> + drag or <kbd>Shift</kbd> + drag the later task onto the task that must happen first. Both stay in place.</div>
    </div>`:''}
    <strong role="status" data-order-status></strong><div class="library-list" data-list></div></section>` :
    `<div class="setup-board205-shell">
      <div class="setup-board205-pane-navigation" role="group" aria-label="Scheduling workspace">
      <button type="button" data-td-pane="board" aria-pressed="true">Scheduling Board</button>
      <button type="button" data-td-pane="tasks" aria-pressed="false">Find Tasks</button></div>
      <div class="setup-board205-main" data-tablet-pane="board">
      <aside class="card setup-board205-backlog"><div class="eyebrow">Current reusable Catalog</div><h3>Needs Scheduling</h3>
      <div class="setup-board205-filters setup-board205-finder"><div class="setup-board205-primary-filters">${stagePicker}
      <label>Work type<select data-td-work-type><option value="CREW">Crew work</option><option value="TECH">Technician work</option></select></label>
      <label>Sort<select data-sort><option>Plan order</option><option>Task name</option><option>Minimum crew</option></select></label></div>
      <label class="setup-board205-search">Task name${searchBox}</label>${button('CLEAR','Clear')}</div>
      <div class="setup-board205-queue" data-queue></div></aside>
      <div class="setup-board205-right"><section class="card setup-board205-planning-header">
      ${header}<p role="status" data-summary></p><strong data-placement role="alert"></strong>
      <div class="setup-board205-actions">${button('SWITCH','Open Takedown catalog')}${button('PICKS','Takedown Pick List')}${button('WORK','Perform Work')}${button('TECH_WORK','Technician work')}${button('TECH_REPORT','Report network work')}${button('REFRESH','Refresh')}
      <label><input type="checkbox" checked data-empty> Empty days</label></div></section>
      <section class="card setup-board205-board"><div class="setup-board205-board-heading"><div class="setup-board205-board-title-row">
      <h3>Rolling Work Days</h3><strong class="setup-board205-current-day" data-current-day></strong><label class="setup-board205-scheduled-search">Find scheduled task<input data-find type="search" placeholder="Stage, Task ID, task name, or Captain"></label></div></div>
      <div class="setup-board205-days" data-list></div></section></div></div></div>`}

    <dialog class="setup-board205-dialog td-task-editor"><form><h2></h2><div data-fields></div>
      <p role="alert"></p><menu><button type="button" data-close>Cancel</button><button type="submit">Save</button></menu>
    </form></dialog></div>`;
  const stage = root.querySelector('[data-stage]');
  const list = root.querySelector('[data-list]');
  const dialog = root.querySelector('dialog');
  const form = dialog.querySelector('form');
  // Offer only missing definitions. Opening a tab is read-only.
  const starters = data.stages.map(s => {
    const existing = new Set(data.tasks.filter(t=>t.stage_id===s.stage_id).map(t=>t.phase));
    const names = [];
    if (Number(s.source_count)>0) {
      if (!existing.has('CORDS')) names.push('Collect power cords into original kits');
      if (!existing.has('PANELS')) names.push('Take down and pack panels');
    }
    if (!existing.has('NETWORK')) names.push('Technician · Network cables');
    return {...s,names};
  }).filter(s=>s.names.length);
  const missing = starters.reduce((n,s)=>n+s.names.length,0);
  const calendar = [];
  for (const cursor=new Date(Date.UTC(year+1,0,1)); calendar.length<10; cursor.setUTCDate(cursor.getUTCDate()+1)) {
    if (cursor.getUTCDay()!==0) calendar.push(cursor.toISOString().slice(0,10));
  }
  // Build from the entire assignment list so filtering cannot drop hidden work.
  function shiftRows(t){
    return data.tasks.filter(x=>x.scheduled && x.work_date===t.work_date && x.shift===t.shift &&
      x.captain_person_id===t.captain_person_id && x.staffing_class===t.staffing_class).sort(tdOrder);
  }
  function arrows(t){
    if(!t.scheduled||!writable)return '';
    const rows=shiftRows(t), i=rows.indexOf(t);
    if(rows.length<2)return '';
    return [-1,1].map(n=>`<button type="button" class="small secondary" data-step="${n}"
      aria-label="Move ${esc(t.task_name)} ${n<0?'up':'down'} in shift" ${rows[i+n]?'':'disabled'}>${n<0?'↑':'↓'}</button>`).join('');
  }
  async function moveWithinShift(t,to){
    if(!current()||pending||!writable)return;
    const rows=shiftRows(t), from=rows.indexOf(t);
    if(from<0||from===to||!rows[to])return;
    rows.splice(to,0,rows.splice(from,1)[0]);
    pending=true;
    feedback.textContent='Saving shift order…';
    try{
      const result=await api(endpoint,commandOptions('POST',{operation:'TAKEDOWN',season_year:year,action:'REORDER',return_board:true,
        task_id:t.task_id,rows:rows.map(x=>({id:x.task_id,revision:x.plan_revision}))}));
      if(current())await board205LoadTakedown(view,true,result.board,'Shift order saved.');
    }catch(err){feedback.textContent=err.message;}
    finally{pending=false;}
  }
  // Keep text/Stage search and allow the displayed Task ID, including "Task 40".
  const matches=(t,q)=>{
    const taskNumber=q.match(/^task\s*#?\s*(\d+)$/i);
    if(taskNumber)return Number(taskNumber[1])===t.task_id;
    if(/^\d+$/.test(q)&&data.tasks.some(row=>row.task_id===Number(q)))return Number(q)===t.task_id;
    return [t.stage_name,t.phase,t.task_name,t.task_snapshot?.task_name,t.instructions,t.specialist,tdRequires(t),tdEquipment(t),tdEquipment(t.task_snapshot||{}),
      t.phase==='NETWORK'&&year===2026?'Rich':'',captain(t.captain_person_id)].join(' ').toLowerCase().includes(q);
  };
  const taskLabel=t=>'Task '+t.task_id+' · '+t.task_name;
  const card = t => {
    const assigned = t.scheduled;
    const task = assigned ? t.task_snapshot : t;
    const specialist = t.staffing_class === 'TECHNICIAN';
    const owner = task.specialist || (t.phase === 'NETWORK' && year === 2026 ? 'Rich' : 'Unassigned');
    const details = [task.crew ? task.crew + (specialist ? ' technician(s)' : ' people estimated') : (specialist?'':'Crew estimate TBD'),task.minutes ? tdDuration(task.minutes) : '',tdEquipment(task)].filter(Boolean);
    if(tdRequires(task))details.push(tdRequires(task));
    if(t.units?.length || t.catalog_units?.length)details.push(tdMaterialText(assigned?t.units:t.catalog_units));
    const warnings=tdDependencyWarnings(t,data.tasks);
    return `<article class="td-task ${assigned?'setup-board205-assignment':'setup-board205-task-card'}" draggable="${Boolean(writable && t.active && t.progress!==100)}" data-drag="${t.task_id}">
      <strong>Task ${t.task_id} · ${esc(task.task_name)}</strong>${!t.active ? ' · Retired' : ''}
      <div class="setup-board205-meta">${esc(t.stage_name)} · Stage-level</div>
      ${specialist ? `<strong class="td-specialist">Technician · ${t.phase==='NETWORK'?'Network cables':'Controllers'} · ${esc(owner)}</strong>` : ''}
      <div class="setup-board205-meta">${esc(details.join(' · '))}</div>
      ${warnings?`<strong class="td-specialist">${esc(warnings)}</strong>`: ''}
      ${task.instructions?`<div class="setup-board205-meta"><strong>Reusable notes:</strong> ${esc(task.instructions)}</div>`:''}
      ${!assigned && specialist ? `<strong>${esc(tdStatus(t))}</strong><div>${t.phase==='NETWORK'?'Scheduling optional · Report without scheduling':'Schedule technician work'}</div>` : ''}
      ${assigned ? `<strong>${esc(tdStatus(t))}</strong>${specialist?'':'<div>Planned crew incl. Captain · '+(t.planned_count||'TBD')+'</div>'}<div>${specialist ? 'No volunteer crew' : esc(captain(t.captain_person_id)) + ' · Deliver by ' + esc(t.delivery_date)}</div>
        ${task.revision !== t.revision ? '<strong>Catalog changed since scheduling</strong>' : ''}
        ${tdMaterialChanged(t)?'<strong>Issued materials differ from catalog</strong>':''}` : ''}
      <div class="td-actions">${arrows(t)}${!writable ? '' :
        (t.active && t.progress!==100 ? button('SCHEDULE',assigned ? 'Reschedule' : 'Schedule',t.task_id) : '') +
        (assigned && !t.progress ? button('UNSCHEDULE','Unschedule',t.task_id) : '')}</div></article>`;
  };
  const board=root.querySelector('.setup-board205-board');
  function updateDay(){
    if(board && current())board205ShowDay(board.querySelector('.setup-board205-board-heading'),
      board.querySelector('[data-current-day]'),board,[...list.querySelectorAll('[data-work-day]')],'No matching days');
  }
  if(board){
    board.onscroll=updateDay;
    list.addEventListener('toggle',updateDay,true);
    // Bind once per pane, detach window listeners when it is replaced.
    root.tdEvents?.abort();
    root.tdEvents=new AbortController();
    for(const type of ['resize','scroll']) window.addEventListener(type,updateDay,{passive:true,signal:root.tdEvents.signal});
  }
  // Keep the exact rendered date/task selection for printing, independent of scroll position.
  let printedDays=[];
  function render() {
    tdStage = stage.value;
    const tasks = data.tasks.filter(t => matches(t,query.value.trim().toLowerCase()) && (!tdStage || String(t.stage_id) === tdStage) && (catalog || t.active || t.scheduled));

    const technicians = tasks.filter(t => t.staffing_class==='TECHNICIAN');
    const regular = tasks.filter(t => t.staffing_class!=='TECHNICIAN');
    const planned = regular.filter(t => t.scheduled);
    root.querySelector('[data-summary]').textContent = catalog ? (query.value.trim()||tdStage?tasks.length+' matching of '+data.tasks.length:tasks.length) + ' saved reusable tasks · ' + missing + ' suggested across all Stages' :
      planned.length + ' regular tasks scheduled · ' + (regular.length - planned.length) + ' need scheduling · ' + technicians.filter(t=>t.complete).length + '/' + technicians.length + ' technician tasks complete · ' + technicians.filter(t=>t.scheduled).length + ' scheduled · '+ tasks.filter(t=>t.complete).length+' complete · '+tasks.filter(t=>t.progress===100&&!t.complete).length+' awaiting packing';
    const suggestions = starters.filter(s=>!tdStage || String(s.stage_id)===tdStage);
    const seed = !suggestions.length ? '' : `<section class="td-day"><h3>Suggested Stage tasks · not saved</h3>
      <p>Cords are listed first for planning. Cords and panels can be scheduled separately or together. Network work is separate. Add controller work where needed.</p>
      ${writable ? button('INITIALIZE','Save '+missing+' missing tasks across all Stages') : ''}
      <details ${catalog && !tasks.length ? 'open' : ''}><summary>Review suggested work by Stage</summary>
      <div class="td-cards">${suggestions.map(s=>`<article class="td-task"><strong>${esc(s.stage_name)}</strong>
        ${s.names.map(n=>'<div>'+esc(n)+'</div>').join('')}</article>`).join('')}</div></details></section>`;
    if (catalog) {
      const closed = new Set([...list.querySelectorAll('details[data-group]:not([open])')].map(d=>d.dataset.group));
      const expanded = key => !closed.has(key) ? 'open' : '';
      const unassigned=!tdStage&&!query.value.trim()&&(data.setup_tasks?.unassigned?.length||data.stage_materials?.unassigned?.length||data.stage_gaps?.unassigned?.length)
        ? '<section class="td-day"><h3>Setup records without a Stage</h3>'+tdStageMaterialReview({stage_id:'unassigned'},data,esc)+'</section>':'';
      list.innerHTML = (query.value.trim()?'':seed) + unassigned + data.stages.map(s=>{
        const rows=tasks.filter(t=>t.stage_id===s.stage_id);
        if (!rows.length) return '';
        const id=s.stage_id;
        return `<details class="library-stage next-stage-group" data-group="${id}" ${expanded(String(id))}>
          <summary class="library-stage-heading">Stage ${esc(s.stage_name.split('-')[0])} — ${esc(s.stage_name)}
          ${button('PRINT','Print Stage',id)}<span class="next-count">${rows.length} tasks</span></summary>
          <div class="next-stage-body">${tdStageMaterialReview(s,data,esc)}<details class="next-scope-group" data-group="scope${id}" ${expanded('scope'+id)}>
          <summary>Stage-level / General <span class="next-count">${rows.length} tasks</span></summary>
          <div class="next-scope-dropzone" data-td-zone="${id}"><div class="library-actions">${writable?button('HERE','Add Task Here',id):''}</div>
          ${rows.map((t,i)=>`<div class="library-task next-task-row" draggable="${writable}" data-td-row="${t.task_id}">
            <div class="library-order">${10*(data.tasks.filter(a=>a.stage_id===id).indexOf(t)+1)}</div>
            <div class="next-task-main"><strong>${esc(t.task_name)}</strong><div class="task-meta">Task ${t.task_id} · ${esc(t.phase)}${t.active?'':' · retired'}</div><div class="task-meta">${esc(tdEquipment(t))}</div></div>
            <div class="task-meta">${t.staffing_class==='TECHNICIAN'?'Technician · '+esc(t.specialist || (t.phase==='NETWORK'&&year===2026?'Rich':'Unassigned')):''}<div data-td-requires>${esc(tdRequires(t)||'No prerequisite')}</div></div>
            <div class="td-catalog-material">
              ${tdCatalogMaterialSummary(t,esc)}
              ${writable?button('MATERIAL','Material',t.task_id):''}</div>
            <div class="library-actions">${writable?[-1,1].map(n=>`<button type="button" class="small secondary" data-td-nudge="${n}" aria-label="Move ${esc(t.task_name)} ${n<0?'up':'down'}" ${rows[i+n]?'':'disabled'}>${n<0?'↑':'↓'}</button>`).join(''):''}
            ${writable && t.staffing_class!=='TECHNICIAN'?button('CREATE','Copy',t.task_id):''}${writable?button('EDIT','Open',t.task_id):''}</div>
          </div>`).join('')}${writable?'<div class="hint" data-last>Drop here to move to end</div>':''}</div></details></div></details>`;
      }).join('') || '<p>No matching tasks.</p>';
      return;
    }
    const days = [...new Set([...calendar,...data.tasks.filter(t=>t.scheduled).map(t=>t.work_date)])].sort();
    const sort=root.querySelector('[data-sort]').value;
    const techQueue=root.querySelector('[data-td-work-type]').value==='TECH';
    const queue=(techQueue?technicians:regular).filter(t=>!t.scheduled && !t.complete);
    if(sort==='Task name') queue.sort((a,b)=>a.task_name.localeCompare(b.task_name));
    if(sort==='Minimum crew') queue.sort((a,b)=>(a.crew??Infinity)-(b.crew??Infinity));
    root.querySelector('[data-queue]').innerHTML=(techQueue?'<p class="hint">Network removal can be reported without a schedule. Assign a day only when useful.</p>':seed)+queue.map(card).join('')+(queue.length?'':'No matching unscheduled tasks.');
    const find=root.querySelector('[data-find]').value.trim().toLowerCase();
    // Count each Captain once in each shift, even across several Stage assignments.
    function crewField(work,key,h){
      const t=work.find(t=>t.shift===h && t.staffing_class!=='TECHNICIAN' && (t.captain_person_id||'TBD')===key);
      if(!t)return '';
      return `<label>${h} Crew w/Captain<input data-count-for="${t.task_id}" type="number" min="1" placeholder="Crew TBD" value="${t.planned_count||''}" ${writable?'':'disabled'}></label>`;
    }
    function shiftText(work,h){
      const tasks=work.filter(t=>t.shift===h);
      const counts=new Map(tasks.filter(t=>t.staffing_class!=='TECHNICIAN').map(t=>[t.captain_person_id,t.planned_count]));
      const sizes=[...counts.values()];
      return h+' · '+tasks.length+' tasks · '+(sizes.length && !sizes.some(Boolean)?'Crew TBD':sizes.reduce((n,x)=>n+(x||0),0)+' volunteers'+(sizes.some(x=>!x)?' · staffing incomplete':''));
    }
    printedDays=[];
    list.innerHTML=days.map((day,i)=>{
      const work=tasks.filter(t=>t.scheduled && t.work_date===day && matches(t,find));
      if(!work.length && (find || !root.querySelector('[data-empty]').checked)) return '';
      const shifts=['AM','PM'];
      const groups=[...new Set(work.filter(t=>t.staffing_class!=='TECHNICIAN').map(group))];
      if(work.some(t=>t.staffing_class==='TECHNICIAN') || (writable && technicians.some(t=>t.active && !t.complete)))groups.push('TECH');
      function group(t){return t.staffing_class==='TECHNICIAN'?'TECH':t.captain_person_id||'TBD';}
      const weekday=new Date(day+'T12:00:00Z').toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'}).toUpperCase();
      printedDays.push({label:'TAKEDOWN DAY '+(i+1)+' · '+weekday+' · '+day,work});
      return `<section class="setup-board205-day" data-work-day="${day}" data-day-label="TAKEDOWN DAY ${i+1} · ${weekday} · ${day}">
        <div class="setup-board205-day-header"><strong>TAKEDOWN DAY ${i+1} · ${weekday} · ${day}</strong>
        <span class="setup-board205-badge">${work.length?'PLANNED':'EMPTY'}</span></div>
        <div class="td-staff">${shifts.map(h=>shiftText(work,h)).join(' · ')}</div>
        <div class="setup-board205-table-wrap"><div class="setup-board205-grid">
        <div class="setup-board205-grid-head">Crew / Captain / Volunteers</div><div class="setup-board205-grid-head">AM</div><div class="setup-board205-grid-head">PM</div>
        ${writable?`<div class="setup-board205-new-crew-row"><div class="setup-board205-new-crew-label">+ New Crew</div>
        ${shifts.map(h=>`<button class="setup-board205-new-crew-drop secondary" data-slot="${day}" data-shift="${h}">Drop here · New ${h} Crew</button>`).join('')}</div>`:''}
        ${groups.map((key,j)=>{
          const letter=String.fromCharCode(65+j);
          return `<div class="setup-board205-crew-row"><div class="setup-board205-crew-label" data-crew-letter="${letter}">
          <strong>${key==='TECH'?'Technicians':'Crew '+letter+' · '+esc(captain(key))}</strong>
          ${key==='TECH'?'':`<div class="setup-board205-crew-counts">${shifts.map(h=>crewField(work,key,h)).join('')}</div><small role="status"></small>`}</div>
          ${shifts.map(h=>`<div class="setup-board205-cell" data-crew-letter="${letter}" data-slot="${day}" data-shift="${h}" data-crew="${key}">
            ${writable?`<button type="button" class="small secondary" data-add-slot>+ ${h} ${key==='TECH'?'technician ':''}task</button>`:''}
            ${work.filter(t=>group(t)===key && t.shift===h).sort(tdOrder).map(card).join('')}</div>`).join('')}</div>`;
        }).join('')}</div></div></section>`;
    }).join('');
    updateDay();
  }
  for(const tab of root.querySelectorAll('[data-td-pane]')) tab.onclick=()=>{
    requestAnimationFrame(updateDay);
    root.querySelector('.setup-board205-main').dataset.tabletPane=tab.dataset.tdPane;
    for(const node of root.querySelectorAll('[data-td-pane]')) node.setAttribute('aria-pressed',String(node===tab));
  };
  const query=root.querySelector('[data-query]');
  query.oninput=render;
  for(const node of root.querySelectorAll('[data-sort],[data-empty],[data-find],[data-td-work-type]')) node.oninput=render;
  // Share Setup edge scrolling. Keep the dragged Takedown ID out of Setup's assignment state.
  let dragged=null, target=null, pending=false;
  const feedback=root.querySelector('[data-placement]');
  function accepts(slot,t){
    return slot && t && !t.complete && (slot.dataset.crew==='TECH')===(t.staffing_class==='TECHNICIAN');
  }
  function highlight(slot){
    if(target===slot)return;
    target?.classList.remove('drop-target');
    target=slot;
    target?.classList.add('drop-target');
  }
  function finishDrag(){
    highlight(null);
    dragged=null;
    board205StopAutoScroll();
    root.querySelector('.dragging')?.classList.remove('dragging');
  }
  root.onchange=async event=>{
    const input=event.target.closest('[data-count-for]');
    if(!input || !writable || !current())return;
    const t=data.tasks.find(t=>t.task_id===Number(input.dataset.countFor));
    const status=input.closest('.setup-board205-crew-label').querySelector('small');
    if(!input.reportValidity()||pending){input.value=t.planned_count||'';return;}
    input.disabled=pending=true;
    status.textContent='Saving…';
    try{
      await tdFieldSave(year,t,'STAFF',{headcount:input.value?Number(input.value):null,staff_revision:t.staff_revision||0});
      if(current())await board205LoadTakedown(view,true);
    }catch(err){status.textContent=err.message;input.value=t.planned_count||'';}
    finally{input.disabled=pending=false;}
  };
  // The shared pointer handler suppresses native drag in prerequisite mode.
  // Only the dependency list changes. Never submit a Stage or shift move.
  if(catalog)list.addEventListener('td-prerequisite',async event=>{
    if(!current()||!writable||pending||dialog.open)return;
    const status=root.querySelector('[data-order-status]');
    const later=data.tasks.find(t=>t.task_id===event.detail.dependentTaskId);
    const first=data.tasks.find(t=>t.task_id===event.detail.prerequisiteTaskId);
    if(!later?.active||!first?.active||later===first){
      status.textContent='Drag the later task onto a different active task.';
      return;
    }
    const links=later.prerequisites||[];
    if(links.some(d=>d.id===first.task_id)){
      status.textContent='Prerequisite already saved.';
      return;
    }
    const prerequisites=[...links,{id:first.task_id,task_name:first.task_name,stage_name:first.stage_name,note:''}];
    pending=true;
    status.textContent='Saving prerequisite…';
    try{
      await api(endpoint,commandOptions('POST',{operation:'TAKEDOWN',season_year:year,action:'PREREQUISITES',
        task_id:later.task_id,revision:later.revision,prerequisites:prerequisites.map(({id,note})=>({id,note}))}));
      if(!current())return;
      later.prerequisites=prerequisites;
      later.revision++;
      render();
      status.textContent='Saved · '+later.task_name+' requires '+first.task_name+'.';
    }catch(err){status.textContent=err.message;}
    finally{pending=false;}
  });
  // Drop before a row, or append in the Stage drop zone, as in the Setup catalog.
  // Always post the full order so a filtered view never drops hidden tasks.
  async function catalogMove(task,before,step){
    if(!catalog||!writable||!current()||pending||!task)return;
    const all=data.tasks.filter(x=>x.stage_id===task.stage_id);
    const previous=all.map(x=>x.task_id);
    const rows=previous.slice(),from=rows.indexOf(task.task_id);
    if(step){
      const visible=all.filter(x=>matches(x,query.value.trim().toLowerCase()));
      const neighbor=visible[visible.indexOf(task)+step];
      if(!neighbor)return;
      const to=rows.indexOf(neighbor.task_id);
      [rows[from],rows[to]]=[rows[to],rows[from]];
    }else{
      if(before===task.task_id)return;
      rows.splice(from,1);
      const to=before==null?rows.length:rows.indexOf(before);
      if(to<0)return;
      rows.splice(to,0,task.task_id);
    }
    if(rows.every((id,i)=>id===previous[i]))return;
    const status=root.querySelector('[data-order-status]');
    pending=true;
    status.textContent='Saving Stage order…';
    try{
      await api(endpoint,commandOptions('POST',{operation:'TAKEDOWN',season_year:year,action:'CATALOG_ORDER',
        stage_id:task.stage_id,previous,rows}));
      if(!current())return;
      const ordered=rows.map(id=>all.find(t=>t.task_id===id));
      let index=0;
      data.tasks=data.tasks.map(t=>t.stage_id===task.stage_id?ordered[index++]:t);
      render();
      status.textContent='Stage order saved';
      list.querySelector('[data-td-row="'+task.task_id+'"]')?.scrollIntoView({block:'nearest'});
    }catch(err){status.textContent=err.message;}
    finally{pending=false;}
  }
  function catalogTarget(e){
    const zone=e.target.closest('[data-td-zone]');
    if(!zone||!dragged||Number(zone.dataset.tdZone)!==dragged.stage_id)return null;
    return e.target.closest('[data-td-row]')||zone;
  }
  root.ondragstart=e=>{
    const row=e.target.closest(catalog?'[data-td-row]':'[data-drag]');
    if(!row || pending || !current() || !writable)return;
    dragged=data.tasks.find(t=>t.task_id===Number(row.dataset.tdRow||row.dataset.drag) && (catalog||t.active));
    if(!dragged)return;
    e.dataTransfer.effectAllowed='move';
    e.dataTransfer.setData('application/x-msb-takedown',String(dragged.task_id));
    row.classList.add('dragging');
  };
  root.ondragend=finishDrag;
  root.ondragleave=e=>{
    if(!root.contains(e.relatedTarget)){highlight(null);board205StopAutoScroll();}
  };
  root.ondragover=e=>{
    if(!dragged)return;
    if(catalog){
      const drop=catalogTarget(e);
      highlight(drop);
      if(drop){
        e.preventDefault();
        e.dataTransfer.dropEffect='move';
        board205AutoScrollPane(nextCatalogScrollOwner(drop),e,()=>Boolean(dragged&&current()));
      }
      return;
    }
    const slot=e.target.closest('[data-slot]');
    const pane=e.target.closest('.setup-board205-board,.setup-board205-backlog');
    board205AutoScrollPane(pane,e,()=>Boolean(dragged && current()));
    if(!accepts(slot,dragged)){highlight(null);return;}
    e.preventDefault();
    e.dataTransfer.dropEffect='move';
    highlight(slot);
  };
  function destination(slot,t){
    const key=slot.dataset.crew;
    const day=slot.dataset.slot;
    // A same-day shift move must not change an earlier material request.
    const delivery=t.scheduled && t.delivery_date<t.work_date && t.delivery_date<=day ? t.delivery_date : null;
    return {work_date:day,shift:slot.dataset.shift,delivery_date:delivery,
      captain_person_id:t.staffing_class==='TECHNICIAN'?null:key ? (Number(key)||null) : (t.captain_person_id||null)};
  }
  function openSlot(slot,t){
    editTask(null,'SCHEDULE',t);
    for(const [name,value] of Object.entries(destination(slot,t))){
      if(form.elements[name]) form.elements[name].value=value??'';
    }
    form.elements.work_date.onchange?.();
  }
  root.ondrop=async e=>{
    if(catalog){
      const drop=catalogTarget(e), task=dragged;
      finishDrag();
      if(!drop)return;
      e.preventDefault();
      e.stopPropagation();
      return catalogMove(task,Number(drop.dataset.tdRow)||null);
    }
    const slot=e.target.closest('[data-slot]');
    const t=dragged;
    finishDrag();
    if(!accepts(slot,t) || pending || !current() || !writable)return;
    e.preventDefault();
    e.stopPropagation();
    // As in Setup, an existing crew is already a complete destination.
    // Review changed catalog snapshots or a new Captain before saving.
    if(!slot.dataset.crew || (t.scheduled && t.task_snapshot.revision!==t.revision)){
      openSlot(slot,t);
      return;
    }
    const dest=destination(slot,t);
    if(t.scheduled && t.work_date===dest.work_date && t.shift===dest.shift &&
      (t.captain_person_id||null)===dest.captain_person_id){
      const target=e.target.closest('[data-drag]');
      const rows=shiftRows(t);
      return moveWithinShift(t,target?rows.findIndex(x=>x.task_id===Number(target.dataset.drag)):rows.length-1);
    }
    pending=true;
    feedback.textContent='Saving '+t.task_name+'…';
    try{
      const result=await api(endpoint,commandOptions('POST',{operation:'TAKEDOWN',season_year:year,
        action:'SCHEDULE',task_id:t.task_id,stage_id:t.stage_id,revision:t.revision,
        plan_revision:t.plan_revision,...dest,return_board:true}));
      if(current())await board205LoadTakedown(view,true,result.board,t.task_name+' scheduled.');
    }catch(error){
      feedback.textContent=error.message;
    }finally{pending=false;}
  };

  stage.onchange = render;
  if(prior){
    query.value=prior.query;
    root.querySelector('[data-find]').value=prior.find;
    root.querySelector('[data-sort]').value=prior.sort;
    root.querySelector('[data-empty]').checked=prior.empty;
    root.querySelector('[data-td-work-type]').value=prior.workType;
    root.querySelector('[data-td-pane="'+prior.pane+'"]').click();
  }
  render();
  if(prior){
    board.scrollTop=prior.board;
    root.querySelector('.setup-board205-backlog').scrollTop=prior.queue;
    updateDay();
  }
  if(savedMessage && feedback)feedback.textContent=savedMessage;
  root.querySelector('[data-close]').onclick = () => dialog.close();
  // Save against the version opened. Never replay an edit across a season change.
  root.onclick = event => {
    if(pending)return;
    const nudge=event.target.closest('[data-td-nudge]');
    if(nudge){
      const task=data.tasks.find(t=>t.task_id===Number(nudge.closest('[data-td-row]').dataset.tdRow));
      return void catalogMove(task,null,Number(nudge.dataset.tdNudge));
    }
    const step=event.target.closest('[data-step]');
    if(step){
      const t=data.tasks.find(x=>x.task_id===Number(step.closest('[data-drag]').dataset.drag));
      if(t)void moveWithinShift(t,shiftRows(t).indexOf(t)+Number(step.dataset.step));
      return;
    }
    const slot = event.target.closest('button[data-slot],[data-add-slot]')?.closest('[data-slot]');
    if (slot && writable && current() && !dialog.open) {
      const options = data.tasks.filter(t=>accepts(slot,t) && matches(t,query.value.trim().toLowerCase()) && t.active && !t.scheduled && (!tdStage || String(t.stage_id)===tdStage));
      dialog.querySelector('h2').textContent = slot.dataset.slot+' · '+slot.dataset.shift;
      form.querySelector('[data-fields]').innerHTML = options.length ?
        '<label>Unscheduled task<select name="choice">'+options.map(t=>
        '<option value="'+t.task_id+'">'+esc(t.stage_name)+' · '+(t.staffing_class==='TECHNICIAN'?'Technician · ':'')+esc(taskLabel(t))+'</option>').join('')+'</select></label>' :
        'No unscheduled tasks here. Save starter tasks or choose another Stage.';
      form.querySelector('[role=alert]').textContent='';
      const next=form.querySelector('[type=submit]');
      next.textContent='Continue';
      next.disabled=!options.length;
      form.onsubmit=e=>{
        e.preventDefault();
        const selected=form.elements.choice.value;
        // Keep focus in this dialog while moving from the picker to the assignment.
        openSlot(slot,options.find(t=>t.task_id===Number(selected)));
      };
      dialog.showModal();
      return;
    }
    const b = event.target.closest('button[data-td]');
    if (!b || !current() || dialog.open) return;
    let action = b.dataset.td;
    if(action==='CLEAR'){stage.value=query.value='';render();return;}
    if(action==='EXPAND'||action==='COLLAPSE'){
      list.querySelectorAll('details[data-group]').forEach(d=>d.open=action==='EXPAND');
      return;
    }
    if(action==='PRINT'){
      event.preventDefault();
      if(!catalog){
        tdPrintSchedule(year,printedDays,captain,root.querySelector('[data-find]').value.trim());
        return;
      }
      const closed=[...list.querySelectorAll('details:not([open])')];
      closed.forEach(d=>d.open=true);
      const other=[...list.querySelectorAll('.library-stage')].filter(d=>b.dataset.key && d.dataset.group!==b.dataset.key);
      other.forEach(d=>d.hidden=true);
      try { window.print(); } finally {other.forEach(d=>d.hidden=false);closed.forEach(d=>d.open=false);}
      return;
    }
    if(action==='TECH_WORK'){
      root.querySelector('[data-td-work-type]').value='TECH';stage.value=query.value='';
      root.querySelector('[data-td-pane="tasks"]').click();render();return;
    }
    if(action==='WORK'||action==='TECH_REPORT'){
      if(action==='TECH_REPORT'){
        const access=appState.access||{};
        tdWorkFilter={key:JSON.stringify([year,access.authenticated_email||'',Number(access.captain_person_id||0)]),choice:'TECH'};
      }
      void navigateSetupView('perform').then(ok=>{if(ok)document.getElementById('td-perform-tab')?.click();});
      return;
    }
    if (action === 'PICKS') {
      window.location.href='pick-list/?operation=TAKEDOWN&season_year='+year;
      return;
    }
    if (action === 'SWITCH') return void navigateSetupView(catalog ? 'td-board' : 'td-catalog');
    if (action === 'REFRESH') return void board205LoadTakedown(view);
    if (!writable) return;
    editTask(b,action);
  };
  function editTask(b,action,selected=null) {
    if(!current() || !writable) return;
    const t = selected || (action==='HERE'?{stage_id:Number(b.dataset.key)}:data.tasks.find(row=>row.task_id===Number(b.dataset.key)) || {});
    if(action==='HERE') action='CREATE';
    const materialOnly=action==='MATERIAL';
    const save = form.querySelector('[type=submit]');
    const message = form.querySelector('[role=alert]');
    const assigned = t.scheduled;
    save.disabled = false;
    save.textContent = 'Save';
    message.textContent = '';
    const verb=b?.textContent || (t.scheduled?'Reschedule':'Schedule');
    dialog.querySelector('h2').textContent = t.task_id ? verb+' · '+t.stage_name+' · '+taskLabel(t) : verb;
    if(action==='SCHEDULE')save.textContent='Save Task '+t.task_id;
    if(materialOnly){
      // A Material action is a focused edit, independent of the Equipment
      // or prerequisite widgets. Never require the user to reopen Setup.
      form.querySelector('[data-fields]').innerHTML=
        tdStageMaterialReview({stage_id:t.stage_id},data,esc)+
        '<fieldset data-materials><legend>Materials from Setup</legend></fieldset>'+
        (t.scheduled?'<label><input type="checkbox" data-apply-issued checked> Apply to this unstarted scheduled task</label>':'');
      form.onsubmit=e=>e.preventDefault();
      if(!dialog.open)dialog.showModal();
      try{
        const materials=tdMaterialEditor(form,t,data,esc,'REVIEW_MATERIALS');
        form.onsubmit=async e=>{
          e.preventDefault();
          if(!current()||save.disabled)return;
          const selected=materials();
          const material_ids=selected===undefined?(t.material_explicit?(t.catalog_units||[]).filter(u=>u.container_id!=null).map(u=>u.container_id):null):selected;
          save.disabled=true;
          try{
            await api(endpoint,commandOptions('POST',{
              operation:'TAKEDOWN',season_year:year,action:'REVIEW_MATERIALS',task_id:t.task_id,
              revision:t.revision,plan_revision:t.plan_revision,material_ids,
              apply_issued:Boolean(form.querySelector('[data-apply-issued]')?.checked)
            }));
            dialog.close();
            if(current())await board205LoadTakedown(view,true,null,'Material assignment saved.');
          }catch(err){message.textContent=err.message;save.disabled=false;}
        };
      }catch(err){
        console.error('Takedown material editor failed',err);
        message.textContent='Could not initialize the material editor: '+err.message;
        save.disabled=true;
      }
      return;
    }
    const stageField = `<label>Stage<select required name="stage_id"><option value="">Choose Stage</option>
      ${options(data.stages,'stage_id','stage_name',t.stage_id || stage.value)}</select></label>`;
    const fields = action === 'INITIALIZE' ? '<p>Save '+missing+' missing reusable tasks across all Stages, including those outside this filter? Existing edits and schedules will be kept. No dates or crews will be assigned.</p>' :
      action === 'NETWORK_ALL' ? '<p>Add a specialist task at every Stage, including those outside this filter. Existing edits are preserved. No work is scheduled automatically.</p>' :
      action === 'CONTROLLERS' ? stageField + '<p>Technician · Controllers. Add once for this Stage. No technician is assigned automatically.</p>' :
      action === 'PAIR' ? stageField + '<p>Add missing cords and panels tasks. Existing edits are preserved.</p>' :
      action === 'UNSCHEDULE' ? '<p>Remove this annual assignment and keep the reusable task?</p>' :
      action === 'SCHEDULE' ? `<div class="setup-board205-form-grid">
        <label>Work day<input type="date" required name="work_date" value="${assigned ? t.work_date : ''}"></label>
        <label>Shift<select name="shift"><option>AM</option><option ${assigned && t.shift==='PM' ? 'selected' : ''}>PM</option></select></label>
        <label>Captain<select name="captain_person_id"><option value="">Captain TBD</option>${captainChoices(t)}</select></label>
        ${t.staffing_class==='TECHNICIAN'?'':'<label>Planned crew including Captain<input type="number" min="1" name="headcount" placeholder="Crew TBD"><small>Shared by this Captain and shift</small></label>'}
        <label>Deliver by (blank uses work day)<input type="date" name="delivery_date" value="${assigned ? t.delivery_date : ''}"></label></div>
        ${tdRequires(t)?'<p>'+esc(tdRequires(t))+'</p>':''}
        ${tdEquipment(t)?'<p><strong>Equipment</strong> '+esc(tdEquipment(t))+'</p>':''}
        <p><strong>Catalog materials:</strong> ${esc(tdMaterialText(t.catalog_units||[]))}</p>
        ${tdMaterialChanged(t)?'<p>Issued materials differ. If physical checks, Takedown movements or labor already exist, the issued material set stays in effect.</p>':''}
        <p>Use the current catalog instructions and estimates. Sundays are excluded.</p>` :
      `${action==='CREATE' ? stageField : esc(t.stage_name)}
       <label>Task name<input name="task_name" maxlength="180" required value="${esc(t.task_name || '')}${action==='CREATE' && t.task_name ? ' copy' : ''}"></label>
       <label>Instructions<textarea name="instructions" rows="4">${esc(t.instructions || '')}</textarea></label>
       <fieldset data-prerequisites><legend>Prerequisites</legend></fieldset>
       <fieldset data-materials><legend>Material · Kits and Containers</legend></fieldset>
       <fieldset data-equipment><legend>Equipment / Resources Needed</legend>

       </fieldset>
       <label>Other equipment notes<input name="equipment" value="${esc(t.equipment || '')}"></label>
       <div class="setup-board205-form-grid"><label>Crew<input type="number" min="1" name="crew" value="${t.crew || ''}"></label>
       ${tdTimeFields(t.minutes)}</div>
       ${action==='EDIT' ? `<label><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active for future scheduling</label>` : ''}`;
    form.querySelector('[data-fields]').innerHTML = fields;
    // Render task details even if one auxiliary widget fails. Failed widgets
    // are left untouched on save, rather than silently removing assignments.
    const initSection=(selector,initialize,fallback)=>{
      const section=form.querySelector(selector);
      if(!section)return null;
      try{return initialize();}
      catch(err){
        console.error('Takedown task editor '+selector,err);
        section.innerHTML='<p role="alert">Editor unavailable; existing values will be preserved. '+esc(err.message)+'</p>'+fallback;
        return null;
      }
    };
    const dependencies=initSection('[data-prerequisites]',()=>tdPrerequisiteEditor(form,t,data.tasks,esc,action),esc(tdRequires(t)));
    const equipment=initSection('[data-equipment]',()=>tdResourceEditor(form,t,esc),esc(tdEquipment(t)));
    const materials=initSection('[data-materials]',()=>tdMaterialEditor(form,t,data,esc,action),esc(tdMaterialText(t.catalog_units||[])));
    if (t.staffing_class === 'TECHNICIAN') {
      // A Captain is not a proxy for a specialist. Preserve the separate work lane.
      form.elements.captain_person_id?.closest('label').remove();
      form.elements.delivery_date?.closest('label').remove();
      if (form.elements.crew) form.elements.crew.closest('label').firstChild.textContent = 'Technicians';
      message.textContent = t.phase==='CONTROLLERS' ? 'Technician · Controllers · Unassigned' : 'Technician · Network cables' + (year===2026 ? ' · Rich' : '');
    }
    // A destination crew owns one count, even when several cards share it.
    const size=form.elements.headcount;
    let staffing;
    if(size){
      const f=form.elements;
      let entered;
      size.oninput=()=>{entered=size.value;};
      const sync=()=>{
        staffing=(data.staffing||[]).find(s=>s.day===f.work_date.value &&
          s.shift===f.shift.value && s.captain===Number(f.captain_person_id.value));
        size.value=staffing ? (staffing.count??'') : (entered??(assigned?t.planned_count:t.crew)??'');
      };
      f.work_date.onchange=f.shift.onchange=f.captain_person_id.onchange=sync;
      sync();
    }
    form.onsubmit = async e => {
      e.preventDefault();
      if (!current() || save.disabled) return;
      const payload = {operation:'TAKEDOWN',season_year:year,action,task_id:t.task_id,stage_id:t.stage_id,
        revision:t.revision,plan_revision:t.plan_revision,...Object.fromEntries(new FormData(form))};
      for (const field of ['minutes','crew','captain_person_id','delivery_date']) if (payload[field]==='') payload[field]=null;
      if(size){
        if(!size.value || Number(size.value)===staffing?.count) delete payload.headcount;
        else payload.staff_revision=staffing?.revision||0;
      }
      if(dependencies)payload.prerequisites=dependencies();
      if(equipment)payload.resources=equipment();
      if(materials){const selected=materials();if(selected!==undefined)payload.material_ids=selected;}
      if(form.elements.hours)tdTotalMinutes(payload);
      if (action==='EDIT') payload.active = form.elements.active.checked;
      save.disabled = true;
      for(const node of form.querySelectorAll('[data-fields] input,[data-fields] select')) node.disabled=true;
      try {
        if(!catalog)payload.return_board=true;
        const result=await api(endpoint, commandOptions('POST',payload));
        dialog.close();
        if (current()) await board205LoadTakedown(view,true,result.board,'Changes saved.');
      } catch (error) {
        message.textContent = error.message;
        for(const node of form.querySelectorAll('[data-fields] input,[data-fields] select')) node.disabled=false;
        save.disabled = false;
      }
    };
    if(!dialog.open) dialog.showModal();
    else form.elements.work_date?.focus();
  }
}


// #423 shares the Perform Work tabs, day grouping, assignment details and #061 operator identity.
// Keep stored minutes unchanged while presenting the same units as Setup.
function tdDuration(total){
  if(!total)return '—';
  return [Math.floor(total/60)?Math.floor(total/60)+' hr':'',total%60?total%60+' min':''].filter(Boolean).join(' ');
}
function tdTimeFields(total,actual=false){
  return `<label>${actual?'Hours worked':'Estimated hours'}<input type="number" inputmode="numeric" min="0" ${actual?'max="24"':''} name="hours" placeholder="0" value="${total?Math.floor(total/60):''}"></label>
    <label>${actual?'Minutes worked':'Estimated minutes'}<input type="number" inputmode="numeric" min="0" max="59" name="minutes" placeholder="0" value="${total?total%60:''}"></label>`;
}
// Compare the issued prerequisites with the complete season, even when
// filtering the board by Stage. A shift alone cannot prove same-shift order.
function tdDependencyWarnings(t,tasks){
  if(!t.scheduled)return '';
  const warnings=[];
  for(const link of t.task_snapshot?.prerequisites||[]){
    const first=tasks.find(x=>x.task_id===link.id);
    if(!first?.scheduled)warnings.push('Unscheduled prerequisite · '+link.task_name);
    else if(first.work_date+first.shift>t.work_date+t.shift)
      warnings.push('Prerequisite scheduled later · '+link.task_name);
  }
  return warnings.join(' · ');
}

function tdRequires(task){
  return task.prerequisites?.length?'Requires '+task.prerequisites.map(d=>
    d.stage_name+' · '+d.task_name+(d.note?' ('+d.note+')':'')).join(', '):'';
}

function tdPrerequisiteEditor(form,task,tasks,esc,action){
  const host=form.querySelector('[data-prerequisites]');
  const links=(task.prerequisites||[]).map(d=>({...d}));
  const eligible=tasks.filter(t=>t.active&&(action==='CREATE'||t.task_id!==task.task_id));
  function paint(){
    host.innerHTML=`<legend>Prerequisites</legend>
      ${links.map((d,i)=>`<div class="action-row" data-dep-index="${i}">
        <span>${esc(d.stage_name)} · ${esc(d.task_name)} ${esc(d.note||'')}</span>
        <button type="button" data-dep="up" ${i?'':'disabled'}>↑</button>
        <button type="button" data-dep="down" ${i+1<links.length?'':'disabled'}>↓</button>
        <button type="button" data-dep="remove">Remove</button></div>`).join('')}
      <label>Prerequisite task<select data-dep-choice><option value="">Choose task</option>
        ${eligible.filter(t=>!links.some(d=>d.id===t.task_id)).map(t=>
          `<option value="${t.task_id}">${esc(t.stage_name)} · ${esc(t.task_name)}</option>`).join('')}</select></label>
      <input data-dep-note maxlength="500" placeholder="Optional prerequisite note">
      <button type="button" data-dep="add">Add prerequisite</button>
      <p>Arrows change review order only. Save the task to keep changes.</p>`;
  }
  host.onclick=e=>{
    const command=e.target.dataset.dep;
    if(!command)return;
    if(command==='add'){
      const selected=eligible.find(t=>t.task_id===Number(host.querySelector('[data-dep-choice]').value));
      if(!selected)return;
      links.push({id:selected.task_id,stage_name:selected.stage_name,task_name:selected.task_name,
        note:host.querySelector('[data-dep-note]').value.trim()});
    }else{
      const i=Number(e.target.closest('[data-dep-index]').dataset.depIndex);
      const [link]=links.splice(i,1);
      if(command!=='remove')links.splice(i+(command==='up'?-1:1),0,link);
    }
    paint();
  };
  paint();
  return ()=>links.map(({id,note})=>({id,note}));
}

// Phase 3: material planning is separate from equipment and from physical scans.
function tdMaterialLabel(u){
  return u.container_id==null?'Missing Display Container':'C'+String(u.container_id).padStart(3,'0')+' · '+(u.description||'No description')+(u.kit?' (Kit)':'');
}
function tdMaterialText(units){
  return units?.length?units.map(tdMaterialLabel).join('; '):'No material assigned';
}
// The reusable row is a compact summary like Setup. A full list is available
// in-place, including for read-only users and printed Stage reviews; it must
// not become a max-content-width action cell when a Stage has many units.
function tdCatalogMaterialSummary(task,esc){
  const units=task.catalog_units||task.units||[];
  const linked=units.filter(u=>u.container_id!=null).length;
  const missing=units.length-linked;
  const mode=task.material_explicit?'Selected materials':'Automatic defaults';
  const detail=units.length>1?`<details class="td-catalog-material-list"><summary>${linked} linked unit${linked===1?'':'s'}${missing?' · '+missing+' missing Container':''}</summary>
    <ul>${units.map(u=>'<li>'+esc(tdMaterialLabel(u))+'</li>').join('')}</ul></details>`:
    '<div class="task-meta">'+esc(tdMaterialText(units))+'</div>';
  return detail+'<div class="task-meta">'+mode+(tdMaterialChanged(task)?' · issued assignment differs':'')+'</div>';
}
function tdMaterialChanged(t){
  if(!t.scheduled || !t.catalog_units)return false;
  const ids=rows=>JSON.stringify((rows||[]).map(u=>u.container_id).sort((a,b)=>a-b));
  return ids(t.catalog_units)!==ids(t.units)||Boolean(t.material_explicit)!==Boolean(t.issued_material_explicit);
}
function tdStageMaterialReview(stage,data,esc){
  if(!data.material_catalog_loaded)return '';
  const links=data.stage_materials[stage.stage_id]||[];
  const tasks=data.tasks.filter(t=>t.stage_id===stage.stage_id&&t.active);
  const options=data.material_options||[];
  const assigned=id=>tasks.filter(t=>t.catalog_units?.some(u=>u.container_id===id));
  const setup=data.setup_tasks[stage.stage_id]||[];
  const gaps=data.stage_gaps?.[stage.stage_id]||[];
  return `<details class="next-scope-group"><summary>Material review · ${links.filter(id=>id!=null).length} linked units · ${links.filter(id=>id!=null&&!assigned(id).length).length} unassigned</summary>
    <div class="task-meta"><strong>Included Setup tasks (reference only)</strong>
    ${setup.map(t=>'<div>Setup '+t.setup_task_id+' · '+esc(t.task_name)+' · Material '+(t.requires_display_material?'checked':'not checked')+'</div>').join('')||'<div>No included Setup tasks</div>'}</div>
    ${links.map(id=>{
      if(id==null)return '<div class="td-specialist">Missing Container assignment for an active Display</div>';
      const u=options.find(o=>o.container_id===id)||{container_id:id};
      const owners=assigned(id);
      const shared=Object.values(data.stage_materials).filter(ids=>ids.includes(id)).length>1||
        data.tasks.filter(t=>t.active&&t.catalog_units?.some(x=>x.container_id===id)).length>1;
      return '<div>'+esc(tdMaterialLabel(u))+' · '+esc(owners.length?owners.map(t=>'Task '+t.task_id).join(', '):'Unassigned')+
       (shared?' · Shared / review stops':'')+(!u.kit&&u.has_manifest===false?' · No active Display manifest':'')+'</div>';
    }).join('')||'<p>No Stage-linked material records. This does not prove that no materials are needed.</p>'}
    ${gaps.map(d=>'<div class="td-specialist">Display '+d.display_id+' · '+esc(d.display_name)+' · '+
      (d.container_id==null?'Missing Container':'Multiple Stage assignments')+'</div>').join('')}</details>`;
}
function tdMaterialEditor(form,task,data,esc,action){
  const host=form.querySelector('[data-materials]');
  const options=data.material_options||[];
  // New / copied OTHER work starts with no inferred assignment.
  const existing=action==='CREATE'?[]:(task.catalog_units||task.units||[]);
  const automatic=action==='CREATE'?[]:(task.automatic_units||existing);
  let selected=existing.filter(u=>u.container_id!=null).map(u=>u.container_id);
  let explicit=action!=='CREATE'&&Boolean(task.material_explicit);
  let changed=false;
  host.innerHTML=`<p class="hint">Automatic assignments reuse the existing Setup material relationships. Customize only which existing units this Takedown task handles; this never changes a Display's assigned Container or a Kit's inventory.</p>
    <label><input type="checkbox" data-custom ${explicit?'checked':''}> Customize task materials (uncheck to use Setup assignments)</label>
    <div data-issued></div><div data-selected></div>
    <div data-material-picker><label>Find Kit or Container<input type="search" data-material-search placeholder="Container ID or description"></label>
    <label>Material<select data-material-options></select></label><button type="button" data-material-add class="secondary">Add material</button></div>`;
  const checkbox=host.querySelector('[data-custom]'),search=host.querySelector('[data-material-search]'),
    select=host.querySelector('[data-material-options]'),picker=host.querySelector('[data-material-picker]');
  function paint(){
    picker.hidden=!explicit;
    const list=explicit?selected.map(id=>options.find(o=>o.container_id===id)||existing.find(u=>u.container_id===id)||{container_id:id}):automatic;
    host.querySelector('[data-selected]').innerHTML=list.length?list.map(u=>
      '<div class="task-meta">'+esc(tdMaterialLabel(u))+(!u.kit&&u.has_manifest===false?' · No active Display manifest':'')+
      (explicit&&u.container_id!=null?' <button type="button" class="small secondary" data-material-remove="'+u.container_id+'">Remove</button>':'')+'</div>').join(''):
      '<p>'+ (explicit?'Explicitly no materials':'No material found in the existing Setup assignments. Review Stage links.') +'</p>';
    if(automatic.some(u=>u.container_id==null)&&explicit)host.querySelector('[data-selected]').insertAdjacentHTML('beforeend','<p class="td-specialist">Missing Display Container remains a packing hold.</p>');
    host.querySelector('[data-issued]').textContent=(explicit?'Custom task assignment.':'Inherited from Setup.')+(task.scheduled?' Issued materials: '+tdMaterialText(task.units||[])+'. Existing physical evidence is protected.':'');
    const q=search.value.trim().toLowerCase();
    const matches=options.filter(u=>!selected.includes(u.container_id)&&tdMaterialLabel(u).toLowerCase().includes(q));
    select.innerHTML=matches.map(u=>'<option value="'+u.container_id+'">'+esc(tdMaterialLabel(u))+'</option>').join('');
    host.querySelector('[data-material-add]').disabled=!matches.length;
  }
  checkbox.onchange=()=>{explicit=checkbox.checked;changed=true;paint();};
  search.oninput=paint;
  host.querySelector('[data-material-add]').onclick=()=>{if(explicit&&select.value){selected.push(Number(select.value));changed=true;paint();}};
  host.querySelector('[data-selected]').onclick=e=>{
    const b=e.target.closest('[data-material-remove]');if(!b||!explicit)return;
    selected=selected.filter(id=>id!==Number(b.dataset.materialRemove));changed=true;paint();
  };
  paint();
  return ()=>changed?(explicit?selected:null):undefined;
}

// Reusable tasks use the shared equipment catalog. Scheduled cards use their saved snapshot.
function tdEquipment(task){
  return [...(task.resources||[]).map(r=>r.resource_name+' × '+r.quantity_required+
    (r.requirement_type==='PREFERRED'?' (preferred)':' (required)')+
    (r.active_flag===false?' · inactive':'')+(r.notes?' · '+r.notes:'')),task.equipment].filter(Boolean).join(' · ');
}

// Reuse the live Setup catalog manager, including its guarded create and edit
// commands. Return it to its original location when the child dialog closes.
async function tdManageResources(refresh){
  const host=document.createElement('dialog');
  host.className='setup-board205-dialog';
  const manager=ensureSetupResourceSection().querySelector('#setup-resource-manager');
  const blocks=[...manager.querySelectorAll('.resource-catalog-edit-block,.resource-create-block')];
  const anchors=blocks.map(block=>{
    const anchor=document.createComment('shared catalog');
    block.before(anchor);
    const hidden=block.hidden;
    block.hidden=false;
    host.append(block);
    return {block,anchor,hidden};
  });
  document.body.append(host);
  const close=host.querySelector('#setup-resource-catalog-close');
  const leave=()=>host.close();
  close?.addEventListener('click',leave);
  host.onclose=()=>{
    close?.removeEventListener('click',leave);
    for(const {block,anchor,hidden} of anchors){anchor.replaceWith(block);block.hidden=hidden;}
    host.remove();
    void refresh();
  };
  host.showModal();
  try{await loadSetupResourceAdminCatalog(true);}
  catch(err){host.close();window.alert(err.message);}
}

function tdResourceEditor(form,task){
  const host=form.querySelector('[data-equipment]');
  const source=ensureSetupResourceSection()?.querySelector('.resource-existing-block');
  // The Setup resource section can be absent after lazy navigation. Use the
  // same picker controls on a detached local element; do not block the task.
  const picker=source?source.cloneNode(true):document.createElement('section');
  if(!source)picker.innerHTML=`<label>Find existing resource<input id="setup-resource-search" type="search"></label>
    <span id="setup-resource-search-count"></span><label>Resource<select id="setup-resource-select"></select></label>
    <label>Quantity<input id="setup-resource-quantity" type="number" min="1" value="1"></label>
    <label>Requirement<select id="setup-resource-requirement"><option value="REQUIRED">Required</option><option value="PREFERRED">Preferred</option></select></label>
    <label>Notes<input id="setup-resource-notes"></label><div id="setup-resource-selection-state"></div>
    <button type="button" id="setup-resource-save">Add Resource to Task</button>`;
  const list=document.createElement('div');
  list.className='resource-list';
  host.append(list,picker);
  // Never duplicate a Setup control ID or let a Takedown action edit a Setup task.
  const controls=new Map();
  for(const field of picker.querySelectorAll('[id]')){
    controls.set(field.id,field);
    field.id=field.id.replace(/^setup-/,'td-');
  }
  const root={getElementById:id=>controls.get(id)};
  const control=name=>controls.get('setup-resource-'+name);
  const model={catalog:[],taskResources:(task.resources||[]).map(r=>({...r}))};
  const save=control('save'), select=control('select');
  const message=control('selection-state');
  const paint=()=>{
    list.innerHTML=resourceRows(model.taskResources)||'<div class="muted">No equipment assigned.</div>';
    renderResourcePicker(root,model);
  };
  async function refresh(){
    save.disabled=true;
    try{
      model.catalog=await loadSetupResourceCatalog(true);
      for(const item of model.taskResources){
        const current=model.catalog.find(r=>r.setup_resource_id===item.setup_resource_id);
        if(current)Object.assign(item,{resource_name:current.resource_name,resource_type:current.resource_type});
        else item.resource_name=item.resource_name.replace(/ · inactive$/,'')+' · inactive';
      }
      paint();
    }catch(err){message.textContent=err.message;save.disabled=true;}
  }
  control('search').oninput=()=>renderResourcePicker(root,model);
  select.onchange=()=>syncResourcePicker(root,model);
  control('notes').maxLength=500;
  control('quantity').required=true;
  save.onclick=()=>{
    const item=model.catalog.find(r=>r.setup_resource_id===Number(select.value));
    if(!item||!control('quantity').reportValidity())return;
    const row={setup_resource_id:item.setup_resource_id,resource_name:item.resource_name,
      resource_type:item.resource_type,quantity_required:Number(control('quantity').value),
      requirement_type:control('requirement').value,notes:control('notes').value.trim()};
    const index=model.taskResources.findIndex(r=>r.setup_resource_id===row.setup_resource_id);
    if(index<0)model.taskResources.push(row);else model.taskResources[index]=row;
    paint();
    message.textContent='Save the task to keep these changes.';
  };
  list.onclick=e=>{
    const button=e.target.closest('.resource-remove');
    if(!button)return;
    model.taskResources=model.taskResources.filter(r=>r.setup_resource_id!==Number(button.dataset.resourceId));
    paint();
  };
  if(control('catalog-toggle'))control('catalog-toggle').onclick=()=>tdManageResources(refresh);
  paint();
  void refresh();
  return ()=>model.taskResources.map(({setup_resource_id,quantity_required,requirement_type,notes})=>
    ({setup_resource_id,quantity_required,requirement_type,notes}));
}

function tdTotalMinutes(payload){
  const total=Number(payload.hours)*60+Number(payload.minutes);
  delete payload.hours;
  payload.minutes=total||null;
  return total;
}
function tdOrder(a,b){
  // Unranked tasks retain catalog order after explicitly ordered work.
  return (a.shift_position??Number.MAX_SAFE_INTEGER)-(b.shift_position??Number.MAX_SAFE_INTEGER);
}
function tdStatus(t){
  if(t.complete)return 'Complete';
  if(t.progress===100)return 'Work reported · awaiting packing';
  return t.progress ? t.progress+'% · In progress' : t.scheduled?'Scheduled':t.phase==='NETWORK'?'Available to report':'Unscheduled';
}
// Use Setup's existing body-level print sheets. Printing the live Takedown
// view directly is unreliable: Setup's global print rules hide other views,
// and the interactive schedule owns a scroll viewport.
function tdPrintSheet(id,mode,html){
  if(document.body.classList.contains(mode))return;
  document.getElementById(id)?.remove();
  const sheet=document.createElement('section');
  sheet.id=id;
  sheet.innerHTML=html;
  document.body.appendChild(sheet);
  document.body.classList.add(mode);
  const cleanup=()=>{
    document.body.classList.remove(mode);
    sheet.remove();
  };
  window.addEventListener('afterprint',cleanup,{once:true});
  try{window.print();}
  catch(error){window.removeEventListener('afterprint',cleanup);cleanup();throw error;}
}

function tdPrintSchedule(year,days,captain,find){
  const esc=board205Esc;
  const count=days.reduce((n,d)=>n+d.work.length,0);
  if(!count){
    window.alert('No scheduled Takedown tasks match the current filters.');
    return;
  }
  // Preserve the displayed day, Captain/technician and AM/PM ordering. Use
  // issued task snapshots and material links, never the editable Catalog.
  const rows=days.map(day=>{
    const groups=new Map();
    for(const t of day.work){
      const key=t.staffing_class==='TECHNICIAN'?'TECH':t.captain_person_id||'TBD';
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(t);
    }
    return '<h2 class="setup-board205-report-scope">'+esc(day.label)+'</h2>'+
      ([...groups].map(([key,work])=>['AM','PM'].map(shift=>{
        const tasks=work.filter(t=>t.shift===shift).sort(tdOrder);
        if(!tasks.length)return '';
        const owner=key==='TECH'?'Technicians':captain(key);
        return '<h3 class="td-print-shift">'+esc(shift+' · '+owner)+
          (key==='TECH'?'':' · Planned crew incl. Captain: '+esc(tasks[0].planned_count||'TBD'))+
          '</h3>'+tasks.map(t=>{
            const task=t.task_snapshot;
            return '<article class="setup-board205-report-task"><strong>Task '+esc(t.task_id)+' · '+esc(task.task_name)+'</strong>'+
              '<div>'+esc(t.stage_name)+' · '+esc(tdStatus(t))+' · Estimated '+esc(tdDuration(task.minutes))+'</div>'+
              (task.instructions?'<div>'+esc(task.instructions)+'</div>':'')+
              (tdRequires(task)?'<div>'+esc(tdRequires(task))+'</div>':'')+
              (tdEquipment(task)?'<div><strong>Equipment:</strong> '+esc(tdEquipment(task))+'</div>':'')+
              (t.units?.length?'<div><strong>Issued materials:</strong> '+esc(tdMaterialText(t.units))+'</div>':
                t.packing_required?'<div><strong>Materials:</strong> No material assigned · Manager review required.</div>':'')+
              '</article>';
          }).join('');
      }).join('')).join('')||'<p>No scheduled work</p>');
  }).join('');
  tdPrintSheet('setup-board205-schedulable-print-sheet','setup-print-schedulable-tasks',
    '<header class="setup-board205-report-header"><div><div class="eyebrow">Takedown · '+esc(year)+' show</div>'+
    '<h1>Takedown Schedule</h1></div><div><strong>'+count+'</strong> scheduled tasks</div></header>'+
    (find?'<p class="setup-board205-report-rule"><strong>Find scheduled task:</strong> '+esc(find)+'</p>':'')+
    '<div class="setup-board205-report-list">'+rows+'</div>');
}

function tdPrintTask(year,t,owner,status,unitText,allTasks){
  const esc=board205Esc, task=t.scheduled?t.task_snapshot:t;
  const units=t.units||[];
  const requires=tdRequires(task),equipment=tdEquipment(task),warnings=tdDependencyWarnings(t,allTasks);
  const handled=u=>u.trailer_loaded||u.workshop_received;
  const caption=u=>'<strong>'+esc(tdMaterialLabel(u))+'</strong>'+
    (u.container_id==null?' · Active Display without a Container. Manager review required.':
      ' · '+esc(unitText(u))+(!u.kit&&!u.expected?.length?' · No active Display manifest. Manager review required.':'')+
      (u.issue?' · Exception: '+esc(u.issue):'')+
      (u.unexpected?.length?' · Wrong Displays: '+esc(u.unexpected.length):'')+
      (u.holds?.length?' · Placement conflicts: '+esc(u.holds.length):''));
  // Each outstanding container gets a writable physical checklist. Whole
  // bulk counts are never divided by Stage. Named Display rows use the
  // canonical Stage mappings, keeping unknown/ambiguous items visible.
  const packingRows=u=>{
    if(handled(u)||!u.container_id)return '';
    if(u.kit)return '<div class="td-print-check-row"><span class="td-print-box"></span>Entire repacked kit checked (record any missing items below).</div>';
    const expected=u.expected||[],groups=u.bulk_groups||[];
    if(!expected.length)return '<div class="td-print-count-row">Actual items: __________ · Inventory review required</div>';
    const counts=u.bulk_count_evidence?.mode==='BULK'?u.bulk_count_evidence.counts||{}:{};
    const bulkIds=new Set(groups.flatMap(g=>g.display_ids));
    const labelled=expected.filter(d=>!bulkIds.has(d.id));
    const stageGroups=u.pack_groups||[];
    const stageGroup=stageGroups.find(g=>Number(g.stage_id)===Number(t.stage_id));
    const stageIds=stageGroup?new Set(stageGroup.display_ids):null;
    const local=d=>stageIds?stageIds.has(d.id):
      !d.stages?.length||d.stages.some(st=>Number(st.stage_id)===Number(t.stage_id));
    const own=labelled.filter(local),other=labelled.filter(d=>!local(d));
    const seen=new Set(u.seen||[]),holds=new Set((u.holds||[]).map(h=>h.id));
    const count=groups.length?'<div class="td-print-count-heading">Captain count · unlabelled items (whole container)</div>'+
      groups.map(g=>'<div class="td-print-count-row"><span>'+esc(g.color)+'</span><span>Expected: '+esc(g.quantity)+
        '</span><span>Actual: '+(Number.isInteger(counts[g.color])?esc(counts[g.color]):'__________')+'</span></div>').join(''):'';
    const checklist=own.length?'<div class="td-print-count-heading">'+(stageGroup?'Stage group · ':'Labelled Displays · ')+own.length+'</div>'+
      '<div class="td-print-check-grid">'+own.map(d=>'<div class="td-print-check-row"><span class="td-print-box">'+(seen.has(d.id)&&!holds.has(d.id)?'✓':'')+
        '</span><span>'+esc(d.name)+' <small>· DISP:'+esc(d.id)+'</small>'+
        (d.stages?.length>1?' · Shared Stage assignment':'')+(!d.stages?.length&&!stageGroup?' · Stage not established':'')+'</span></div>').join('')+'</div>':'';
    const shared=other.length?'<div class="td-print-shared-note">'+other.length+
      ' labelled Display'+(other.length===1?'':'s')+' assigned to other Stage(s); coordinate shared-container packing before final release.</div>':'';
    const warning=stageGroups.length&&!stageGroup?'<div class="td-print-shared-note">No matching Stage group is recorded; review the shared trailer assignment.</div>':'';
    return count+checklist+shared+warning;
  };
  const outstanding=units.filter(u=>!handled(u)),done=units.filter(handled);
  const material=units.length?
    (outstanding.length?'<ul class="td-print-unit-list">'+outstanding.map(u=>'<li class="td-print-container"><div class="td-print-container-heading">'+caption(u)+'</div>'+packingRows(u)+'<div class="td-print-container-notes">Exceptions / missing items: __________________________________________</div></li>').join('')+'</ul>':
      '<p>No units awaiting trailer loading.</p>')+
    (done.length?'<h4>Already loaded / received · '+done.length+'</h4><ul class="td-print-unit-list">'+done.map(u=>'<li>'+caption(u)+'</li>').join('')+'</ul>':''):
    '<p>'+esc(t.packing_required?'No material assigned · Manager review required.':'No issued materials.')+'</p>';
  // Reuse the Setup Task Cover Sheet print mode, including its portrait page
  // and writable field-notes area. Nothing here records work or packing.
  tdPrintSheet('setup-perform-print-sheet','setup-print-perform-task',`
    <header class="setup-perform-print-header">
      <div><div class="eyebrow">Captain / field execution · ${esc(year)} show</div><h1>Takedown Task Cover Sheet</h1></div>
      <div class="setup-perform-print-generated"><strong>Generated:</strong> ${esc(new Date().toLocaleString('en-US',{timeZone:'America/Chicago'}))}</div>
    </header>
    <h2>${esc(task.task_name)}</h2>
    <div class="setup-perform-print-meta">
      <div><strong>Scope:</strong> ${esc(t.stage_name)}</div>
      <div><strong>Scheduled:</strong> ${esc(t.scheduled?t.work_date+' · '+t.shift:'Network removal · no schedule required')}</div>
      <div><strong>${t.staffing_class==='TECHNICIAN'?'Technician':'Captain'}:</strong> ${esc(owner)}</div>
      <div><strong>Task ID:</strong> ${esc(t.task_id)}</div>
      <div><strong>Planned crew:</strong> ${esc(t.planned_count??task.crew??'TBD')}</div>
      <div><strong>Expected:</strong> ${esc(tdDuration(task.minutes))}</div>
      <div><strong>Status:</strong> ${esc(status)}</div>
    </div>
    ${warnings?'<div class="setup-perform-print-warning">'+esc(warnings)+'</div>':''}
    <section class="td-print-section"><h3>Instructions</h3><p class="td-print-text">${esc(task.instructions||'No additional instructions recorded.')}</p>
      ${requires?'<p>'+esc(requires)+'</p>':''}${equipment?'<p><strong>Equipment:</strong> '+esc(equipment)+'</p>':''}</section>
    <section class="td-print-section td-print-work-notes"><h3>Field notes / corrections / problems</h3>
      <div>________________________________________________________________________________</div>
      <div>________________________________________________________________________________</div>
    </section>
    <section class="td-print-section"><h3>Issued materials / packing · ${units.length}</h3>${material}</section>
    ${t.reports?.length?'<section class="td-print-section"><h3>Work already reported</h3>'+t.reports.map(r=>
       '<p>'+esc([r.actual_date,r.reporter_name,r.actual_crew+' people',tdDuration(r.minutes),r.percent_done+'%',r.notes].filter(Boolean).join(' · '))+'</p>').join('')+'</section>':''}

  `);
}

async function tdFieldSave(year,t,action,fields){
  const result=await api('api/setup/scheduling-board/takedown/field',commandOptions('POST',{
    ...fields,action,operation:'TAKEDOWN',season_year:year,task_id:t.task_id,plan_revision:t.plan_revision
  }));
  if(!result.saved)throw new Error('Save not confirmed. Refresh before retrying.');
}
let tdFieldRequest=0;
// Keep a deliberate choice (including All) only for this login and season.
let tdWorkFilter={key:null,choice:null};
async function tdRenderWork(host){
  const esc=board205Esc, year=Number(appState.seasonYear),token=++tdFieldRequest;
  const current=()=>token===tdFieldRequest&&year===Number(appState.seasonYear)&&!host.hidden;
  const code=id=>'C'+String(id).padStart(3,'0');
  const access=appState.access||{};
  const manager=access.can_manage_setup;
  const operator=manager||access.role_name==='Production Crew'||access.policy_names?.includes('Production Crew');
  const captainId=Number(access.captain_person_id||0);
  const key=JSON.stringify([year,access.authenticated_email||'',captainId]);
  const completed=tdWorkFilter.key===key && host.querySelector('[data-completed]')?.checked;
  host.innerHTML='<p>Loading Takedown work…</p>';
  let board;
  async function load(){
    const data=(await api('api/setup/scheduling-board/takedown?season_year='+year,{cache:'no-store'})).board;
    if(!current())return;
    if(Number(data.session?.season_year)!==year)throw new Error('Check the season before reporting.');
    board=data;
  }
  try{await load();}catch(error){if(current())host.textContent=error.message;return;}
  if(!current())return;
  const canWrite=operator&&!['COMPLETE','HISTORICAL_VERIFICATION'].includes(board.session.session_status);
  // Reporting filters must still find historical assignments.
  const reportingCaptains=new Map(board.captains.map(c=>[c.person_id,c.display_name]));
  for(const t of board.tasks){
    if(t.scheduled && t.captain_person_id && !reportingCaptains.has(t.captain_person_id))
      reportingCaptains.set(t.captain_person_id,t.captain_display_name||'Person '+t.captain_person_id);
  }
  const workTask=t=>t.scheduled?t.task_snapshot:t;
  const unscheduledNetwork=t=>t.phase==='NETWORK'&&!t.scheduled&&(t.active||t.reports?.length);
  const owner=t=>t.staffing_class==='TECHNICIAN'?workTask(t).specialist||(t.phase==='NETWORK'&&year===2026?'Rich':'Technician'):
    reportingCaptains.get(t.captain_person_id)||'Captain TBD';
  host.innerHTML=`<div class="section-title"><h2>Perform Takedown Work · ${year} show</h2>
    <button type="button" data-reload>Refresh</button></div>
    <div class="action-row" aria-label="Takedown work type">
      <button type="button" data-td-work-mode="GENERAL">Scheduled work</button>
      <button type="button" data-td-work-mode="TECH">Technician Work · ${board.tasks.filter(t=>t.staffing_class==='TECHNICIAN'&&(t.scheduled||unscheduledNetwork(t))&&!t.complete).length} remaining</button>
      <button type="button" data-td-work-mode="TRAILERS">Shared trailer loading · Stage groups</button>
    </div>
    <div class="next-perform-toolbar"><label>Work / Captain<select data-filter><option value="">All scheduled work</option>
      ${[...reportingCaptains].map(([id,name])=>`<option value="${id}">${esc(name)}</option>`).join('')}
      <option value="TECH">Technicians · includes unscheduled network work</option><option value="TBD">Captain TBD</option></select></label>
      <label><input type="checkbox" data-completed> Show completed</label>
      <label>Find task or Stage<input type="search" data-search></label></div>
    <p data-count role="status"></p><div data-trailers></div><div data-ready></div><div data-work></div>
    <dialog class="setup-board205-dialog td-planning"><form><h2></h2><div data-fields></div>
    <p role="alert"></p><menu><button type="button" data-close>Close</button><button type="submit">Save report</button></menu></form></dialog>`;
  const get=q=>host.querySelector(q);
  const filter=get('[data-filter]'),show=get('[data-completed]'),search=get('[data-search]');
  const dialog=get('dialog'),form=get('form'),fields=get('[data-fields]'),error=get('[role=alert]');
  const submit=get('[type=submit]');
  if(tdWorkFilter.key!==key || !Array.from(filter.options).some(o=>o.value===tdWorkFilter.choice)){
    tdWorkFilter={key,choice:null};
  }
  // Access already resolves the authenticated email to the People record.
  const mine=captainId && board.tasks.some(t=>t.scheduled && t.staffing_class!=='TECHNICIAN'
    && Number(t.captain_person_id)===captainId);
  filter.value=tdWorkFilter.choice??(mine?String(captainId):'');
  show.checked=Boolean(completed);
  let trailerMode=tdWorkFilter.mode==='TRAILERS';
  const unitText=u=>u.unverified_load?(u.workshop_received?'Received · Inventory review required':'On return trailer · Inventory review required'):u.workshop_received?'Received at Workshop':u.trailer_loaded?'On return trailer':u.ready?'Ready for pickup':u.issue?'Exception':u.state==='READY'?'Recheck required':u.state==='CHECKED'?'Awaiting release':u.state==='OPEN'?'Checking':'Check packing';
  function render(){
    const tasks=board.tasks.filter(t=>t.scheduled||(filter.value==='TECH'&&unscheduledNetwork(t)));
    for(const b of host.querySelectorAll('[data-td-work-mode]')){
      const selected=b.dataset.tdWorkMode===(trailerMode?'TRAILERS':filter.value==='TECH'?'TECH':'GENERAL');
      b.classList.toggle('secondary',!selected);
      b.setAttribute('aria-pressed',String(selected));
    }
    get('.next-perform-toolbar').hidden=trailerMode;
    for(const selector of ['[data-count]','[data-ready]','[data-work]'])get(selector).hidden=trailerMode;
    get('[data-trailers]').hidden=!trailerMode;
    const done=tasks.filter(t=>t.complete).length;
    const waiting=tasks.filter(t=>!t.complete&&t.progress===100).length;
    const visible=tasks.filter(t=>(show.checked||!t.complete)&&(!filter.value||filter.value===String(t.staffing_class==='TECHNICIAN'?'TECH':t.captain_person_id||'TBD'))&&
      [t.stage_name,workTask(t).task_name,owner(t),t.work_date,...(t.units||[]).map(u=>code(u.container_id))].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()))
      .sort((a,b)=>(a.scheduled? a.work_date+a.shift:'9999').localeCompare(b.scheduled? b.work_date+b.shift:'9999')||tdOrder(a,b));
    get('[data-count]').textContent=tasks.filter(t=>t.scheduled).length+' scheduled · '+board.tasks.filter(unscheduledNetwork).length+' unscheduled network tasks · '+done+' complete · '+(tasks.length-done)+' remaining · '+waiting+' awaiting packing · '+visible.length+' shown';
    // Show approved shared trailers even if their Stage assignments are not yet
    // scheduled. A physical scan is still required before any confirmation.
    const trailers=get('[data-trailers]');
    const groupOpen=new Set([...trailers.querySelectorAll('details[data-trailer-group][open]')].map(d=>d.dataset.trailerGroup));
    trailers.innerHTML=(board.group_trailers||[]).length?'<section class="next-scope-group td-trailers"><h3>Shared trailer loading · Stage groups</h3>'+
      '<p>In Record Location → Trailer Loading, scan the trailer to confirm loaded Stage groups. Or choose an assigned task below for packing and release.</p>'+
      board.group_trailers.map(u=>{
        const assignments=board.tasks.filter(t=>t.scheduled&&t.units?.some(x=>x.container_id===u.container_id));
        const candidates=board.tasks.filter(t=>t.scheduled&&t.phase==='PANELS'&&u.pack_groups.some(g=>g.stage_id===t.stage_id));
        const confirmed=id=>(u.seen||[]).includes(id)&&!(u.holds||[]).some(h=>h.id===id);
        return `<article class="td-task" data-trailer="${u.container_id}">
          <strong>${code(u.container_id)} · ${esc(u.description)}</strong>
          <div>${u.pack_groups.length} Stage groups ${u.issue?' · Packing exception':''}</div>
          ${u.pack_groups.map(g=>`<details data-trailer-group="${u.container_id}-${g.stage_id}" ${groupOpen.has(u.container_id+'-'+g.stage_id)?'open':''}><summary>${esc(g.stage_name)} · ${g.display_ids.filter(confirmed).length}/${g.display_ids.length} confirmed</summary>
             ${(g.displays||[]).map(d=>'<div>'+esc(d.name)+' · Display '+d.id+'</div>').join('')}</details>`).join('')||'<p>No unique Stage groups recorded. Review Setup assignments; do not confirm a guessed group.</p>'}
          ${assignments.length?`<label>Scheduled packing task<select data-trailer-task>
            ${assignments.map(t=>'<option value="'+t.task_id+'">'+esc(t.stage_name+' · '+workTask(t).task_name+' · '+owner(t))+'</option>').join('')}</select></label>
            <button type="button" data-trailer-pack>${canWrite?'Open packing':'View packing'}</button>`:
            '<p>No scheduled packing task. Use Record Location → Trailer Loading to check the trailer; assign the appropriate packing task for Captain release.</p>'+
            (manager&&canWrite&&candidates.length?`<label>Review a scheduled Stage task<select data-trailer-review-task>
              ${candidates.map(t=>'<option value="'+t.task_id+'">'+esc(t.stage_name+' · '+workTask(t).task_name)+'</option>').join('')}</select></label>
              <button type="button" data-trailer-review>Review task materials</button>`:'')}</article>`;
      }).join('')+'</section>':'';
    // Keep one physical unit across all shared assignments and Captain filters.
    const ready=new Map(), loaded=new Map();
    for(const t of board.tasks.filter(x=>x.scheduled))for(const u of t.units||[]){
      if(u.workshop_received) continue;
      if(u.trailer_loaded) loaded.set(u.container_id,u);
      else if(u.ready) ready.set(u.container_id,u);
    }
    const pickup=get('[data-ready]');
    const expanded=ready.size && (pickup.dataset.total!==String(ready.size)||pickup.querySelector('details[open]'));
    pickup.dataset.total=String(ready.size);
    pickup.innerHTML=`<details class="next-scope-group" ${expanded?'open':''}><summary class="${ready.size?'td-released':''}">Ready for pickup · ${ready.size} park-wide</summary>
      ${[...ready.values()].map(u=>`<p><strong>${code(u.container_id)}</strong> ${esc(u.description)} · ${esc(u.pickup_spot)}</p>`).join('')}</details>`;
    if(loaded.size) pickup.insertAdjacentHTML('beforeend',
      `<details class="next-scope-group"><summary>On return trailer · ${loaded.size} awaiting Workshop receipt</summary>
      ${[...loaded.values()].map(u=>`<p><strong>${code(u.container_id)}</strong> ${esc(u.description)}</p>`).join('')}</details>`);
    if(board.inventory_review?.length) pickup.insertAdjacentHTML('beforeend',
      '<details class="next-scope-group" open><summary>Inventory review required · '+board.inventory_review.length+'</summary>'+
      board.inventory_review.map(u=>'<p><strong>'+code(u.container_id)+'</strong> '+esc(u.description)+' · '+esc(u.count_evidence||'Not counted')+' · Packing not verified</p>').join('')+'</details>');
    let last='';
    get('[data-work]').innerHTML=visible.map(t=>{
      const stamp=t.scheduled?t.work_date+' · '+t.shift:'Network removal · no schedule required';
      const title=last===stamp?'':`<h3>${stamp}</h3>`;
      last=stamp;
      // Packing and work reports are independent. A checked unit still needs release.
      const units=t.units||[];
      const left=units.filter(u=>!u.ready);
      const materialReview=t.packing_required&&(!units.length||left.some(u=>!u.container_id||(!u.kit&&!u.expected?.length)));
      const hold=t.packing_required&&left.some(u=>u.container_id&&(u.issue||u.unexpected?.length||u.holds?.length||['READY','CHECKED'].includes(u.state)&&!u.accurate));
      const release=left.some(u=>u.state==='CHECKED'&&u.accurate);
      const state=t.complete?'COMPLETE':hold?'HOLD':materialReview?'REVIEW':release?'RELEASE':t.progress===100?'PACK':t.progress?'IN_PROGRESS':t.scheduled?'SCHEDULED':'AVAILABLE';
      const status=hold?'Packing hold':materialReview?'Needs material review':release?'Checked · awaiting pickup release':tdStatus(t);
      const action=hold?'Review packing':release?'Review for pickup':'Check Packing';
      const currentUnits=units.filter(u=>u.container_id);
      const handled=u=>u.trailer_loaded||u.workshop_received;
      const pendingUnits=units.filter(u=>!handled(u)),handledUnits=units.filter(handled);
      const unitRow=u=>u.container_id&&t.scheduled?`<div class="td-work-unit"><button type="button" class="secondary" data-pack="${u.container_id}">${code(u.container_id)} · ${unitText(u)}</button><span>${esc(u.description)}
          ${!u.kit&&!u.expected?.length?' · No active Display manifest. Manager: verify the assigned container and correct its inventory before packing.':''}
          ${u.issue?' · Exception: '+esc(u.issue):''}${u.unexpected?.length?' · Wrong Displays: '+u.unexpected.length+'; open packing to confirm physical removal.':''}
          ${u.holds?.length?' · Placement conflicts: '+u.holds.length+'; open packing and rescan the flagged Displays.':''}</span></div>`:
          '<p>Task '+t.task_id+' · Active Display without a Container. Correct its actual inventory assignment; do not mark it packed.</p>';

      return title+`<details class="next-perform-task next-perform-assignment" data-job="${t.task_id}" data-state="${state}">
        <summary><strong>${esc(t.stage_name)} · ${esc(workTask(t).task_name)}</strong>
          <span class="td-owner">${esc(owner(t))}</span>
          <span class="next-perform-assignment-pills">
            <span class="pill setup-work-status" data-work-status="${state}">${esc(status)}</span>
            ${units.length?`<span class="td-unit-count">${units.length-left.length}/${units.length} ready</span>`:''}
          </span>
          <span class="td-work-actions">
            ${canWrite && t.progress!==100 && (t.scheduled||t.active)?'<button type="button" class="small" data-report>Report Work</button>':''}
            ${manager&&canWrite&&t.scheduled&&(t.packing_required||materialReview||tdMaterialChanged(t))?'<button type="button" class="small" data-review-materials>Review materials</button>':''}
            ${canWrite&&t.scheduled&&t.packing_required&&currentUnits.length&&left.length?`<button type="button" class="small" data-pack="">${action}</button>`:''}
          </span></summary>
        <p>${esc(workTask(t).instructions)}</p>
        ${tdRequires(workTask(t))?'<p>'+esc(tdRequires(workTask(t)))+'</p>':''}
        ${tdEquipment(workTask(t))?'<p><strong>Equipment</strong> '+esc(tdEquipment(workTask(t)))+'</p>':''}
        <p>Planned crew ${t.planned_count||'—'} · ${tdDuration(workTask(t).minutes)} estimated</p>
        <div class="next-perform-actions"><button type="button" class="secondary next-print-task" data-print-task>Print Task</button></div>
        ${(t.reports||[]).map(r=>`<p>${esc(r.actual_date)} · ${esc(r.reporter_name)} · ${r.actual_crew} people · ${tdDuration(r.minutes)} · ${r.percent_done}% · ${esc(r.notes)}</p>`).join('')}

        ${t.packing_required&&!units.length?'<p>Task '+t.task_id+' · No material assigned. '+(manager?'Use Review materials to choose the correct kits or containers, or explicitly confirm none are required.':'Ask a Manager to open Review materials on this task.')+'</p>':''}
        ${units.length?'<p class="td-issued-material-label"><strong>'+units.length+' issued material units</strong> · '+
          (t.issued_material_explicit?'Selected materials':'Automatic Stage defaults')+' · '+pendingUnits.length+' not yet loaded/received</p>':''}
        <div class="td-work-unit-list">${pendingUnits.map(unitRow).join('')}</div>
        ${handledUnits.length?'<details class="td-handled-units"><summary>Already loaded / received · '+handledUnits.length+
          (handledUnits.some(u=>u.unverified_load)?' · '+handledUnits.filter(u=>u.unverified_load).length+' inventory review':'')+
          '</summary><div class="td-work-unit-list">'+handledUnits.map(unitRow).join('')+'</div></details>':''}
        </details>`;
    }).join('')||'<p>No matching work. Try Show completed, All scheduled work or Technicians.</p>';
  }
  filter.onchange=()=>{trailerMode=false;tdWorkFilter={key,choice:filter.value};render();};
  for(const b of host.querySelectorAll('[data-td-work-mode]'))b.onclick=()=>{
    if(b.dataset.tdWorkMode==='TRAILERS'){
      trailerMode=true;tdWorkFilter={key,choice:filter.value,mode:'TRAILERS'};render();
    }else{
      filter.value=b.dataset.tdWorkMode==='TECH'?'TECH':mine?String(captainId):'';
      filter.onchange();
    }
  };
  show.onchange=search.oninput=render;
  get('[data-reload]').onclick=()=>tdRenderWork(host);
  render();
  let busy=false;
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  get('[data-close]').onclick=()=>{if(!busy)dialog.close();};
  let dialogGeneration=0;
  function open(t){
    dialogGeneration++;
    fields.onclick=fields.onkeydown=null;
    dialog.classList.remove('td-scanning');
    get('[data-close]').textContent='Close';
    get('dialog h2').textContent=t.stage_name+' · '+workTask(t).task_name;
    error.textContent='';
    submit.hidden=false;
    submit.textContent='Save report';
    form.onsubmit=e=>e.preventDefault();
    dialog.showModal();
  }
  get('[data-trailers]').onclick=e=>{
    if(!e.target.closest('[data-trailer-pack],[data-trailer-review]')||busy||!current())return;
    const card=e.target.closest('[data-trailer]');
    if(e.target.closest('[data-trailer-review]')){
      const task=board.tasks.find(x=>x.task_id===Number(card.querySelector('[data-trailer-review-task]').value));
      if(task&&manager&&canWrite)void reviewMaterials(task);
      return;
    }
    const t=board.tasks.find(x=>x.task_id===Number(card.querySelector('[data-trailer-task]').value));
    if(!t)return;
    open(t);
    submit.hidden=true;
    packing(t.task_id,Number(card.dataset.trailer));
  };
  async function reviewMaterials(t){
    open(t);
    const generation=dialogGeneration;
    fields.textContent='Loading material review…';
    submit.hidden=true;
    try{
      const catalog=(await api('api/setup/scheduling-board/takedown?season_year='+year+'&catalog=1',{cache:'no-store'})).board;
      if(!current()||!dialog.open||generation!==dialogGeneration)return;
      const task=catalog.tasks.find(x=>x.task_id===t.task_id);
      if(!task?.scheduled)throw new Error('Assignment changed. Refresh work.');
      fields.innerHTML=`<p>Review the reusable material assignment for Task ${task.task_id}. This does not confirm physical packing.</p>
        ${tdStageMaterialReview({stage_id:task.stage_id},catalog,esc)}
        <fieldset data-materials><legend>Materials</legend></fieldset>
        <label><input type="checkbox" data-material-apply ${!(t.reports?.length||t.units?.some(u=>u.trailer_loaded||u.workshop_received||u.state&&u.state!=='NEW'))?'checked':''}> Apply to this unstarted scheduled task now</label>
        <p class="hint">The date, Captain, crew and task instructions stay unchanged. If work or physical evidence already exists on either material set, the issued assignment is protected; no changes will be saved with this option selected.</p>`;
      const selected=tdMaterialEditor(form,task,catalog,esc,'REVIEW_MATERIALS');
      submit.textContent='Save material review';
      submit.hidden=false;
      form.onsubmit=async e=>{
        e.preventDefault();
        if(busy||!current())return;
        const ids=selected();
        const material_ids=ids===undefined?(task.material_explicit?(task.catalog_units||[]).filter(u=>u.container_id!=null).map(u=>u.container_id):null):ids;
        busy=submit.disabled=true;
        try{
          const result=await api('api/setup/scheduling-board/takedown',commandOptions('POST',{
            operation:'TAKEDOWN',season_year:year,action:'REVIEW_MATERIALS',task_id:task.task_id,
            revision:task.revision,plan_revision:task.plan_revision,material_ids,apply_issued:get('[data-material-apply]').checked
          }));
          if(!result.saved)throw new Error('Save not confirmed. Refresh before retrying.');
          dialog.close();
          await tdRenderWork(host);
        }catch(err){error.textContent=err.message;}
        finally{busy=submit.disabled=false;}
      };
    }catch(err){if(dialog.open&&generation===dialogGeneration)error.textContent=err.message;}
  }
  get('[data-work]').onclick=e=>{
    const row=e.target.closest('[data-job]');
    if(!row||!current()||busy)return;
    const t=board.tasks.find(t=>t.task_id===Number(row.dataset.job));
    if(e.target.closest('[data-report],[data-pack],[data-review-materials],[data-print-task]'))e.preventDefault();
    if(e.target.closest('[data-print-task]')){
      tdPrintTask(year,t,owner(t),row.querySelector('[data-work-status]').textContent,unitText,board.tasks);
    }else if(e.target.closest('[data-review-materials]')){
      if(manager&&canWrite)void reviewMaterials(t);
    }else if(e.target.closest('[data-report]')){
      open(t);
      fields.innerHTML=`<div class="setup-board205-form-grid">
        <label>Actual work date<input name="actual_date" required type="date" value="${t.scheduled?t.work_date:new Date().toLocaleDateString('en-CA',{timeZone:'America/Chicago'})}"></label>
        <label>${t.staffing_class==='TECHNICIAN'?'Actual technicians':'Actual crew including Captain'}<input name="actual_crew" required type="number" min="1"></label>
        ${tdTimeFields(null,true)}
        <label>Overall percent done<input type="number" name="percent_done" required min="${t.progress||1}" max="100"></label></div>
        <label>Notes or remaining work<textarea name="notes" maxlength="2000"></textarea></label>
        ${t.packing_required?'100% records the work. The task stays open until all required units pass Check Packing and are ready for pickup.':''}`;
      form.onsubmit=async event=>{
        event.preventDefault();
        if(busy||!current())return;
        const report=Object.fromEntries(new FormData(form));
        const minutes=tdTotalMinutes(report);
        if(!Number.isInteger(minutes)||minutes<1||minutes>1440){
          error.textContent='Enter between 1 minute and 24 hours for this report.';
          return;
        }
        busy=submit.disabled=true;
        try{
          if(unscheduledNetwork(t))await tdFieldSave(year,t,'REPORT_UNSCHEDULED_NETWORK',{...report,task_revision:t.revision,report_revision:t.reports?.at(-1)?.report_id||0});
          else await tdFieldSave(year,t,'REPORT',report);
          dialog.close();
          await tdRenderWork(host);
        }catch(err){error.textContent=err.message;}
        finally{busy=submit.disabled=false;}
      };
    }else if(e.target.closest('[data-pack]')){
      const id=Number(e.target.closest('[data-pack]').dataset.pack);
      open(t);
      submit.hidden=true;
      packing(t.task_id,id);
    }
  };
  function packing(taskId,id){
    openPackingScanner(taskId,id,{
      dialog,fields,error,get,getBoard:()=>board,manager,access,canWrite,esc,code,unitText,
      current,year,tdFieldSave,load,render,
      get busy(){return busy;},set busy(value){busy=value;}
    });
  }
}
