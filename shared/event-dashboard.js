import { accountRequest, atlasAccount } from './account-menu.js';

const MODES = [['normal', 'Constructed'], ['pack', 'Limited'], ['anarchy', 'Anarchy']];
const modeName = mode => MODES.find(([id]) => id === mode)?.[1] ?? mode;
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const dateText = value => value ? new Date(Number(value) * 1000).toLocaleString() : 'Not set';
const label = value => String(value ?? '').replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const eventStatus = value => ({ registration: 'Registration open', checkin: 'Check-in', building: 'Deck building' })[value] ?? label(value);

/** Mount the event list and its selected event details into a page-owned element. */
export function mountEventDashboard(root, { onBuild = null, catalogSha = null } = {}) {
  let selectedId = null;
  let detailRevision = null;
  let timer = null;
  let failures = 0;
  let stopped = false;
  let serverOffset = 0;
  let lockAttempt = false;
  let releaseLock = null;
  let ownsLock = false;
  const supportsLocks = Boolean(navigator.locks?.request);
  const pathEventId = () => /^\/events\/([a-f0-9]{64})$/.exec(location.pathname)?.[1] || null;
  selectedId = pathEventId();
  const layout = el('section', null, 'event-dashboard atlas-panel');
  const header = el('header', null, 'event-dashboard__header');
  const title = el('h2', 'Events');
  const list = el('div', null, 'event-dashboard__list');
  const detail = el('section', null, 'event-dashboard__detail');
  const message = el('p', '', 'event-dashboard__message');
  const toolbar = el('div', null, 'event-dashboard__toolbar');
  const refresh = el('button', 'Refresh');
  refresh.type = 'button';
  toolbar.append(refresh);
  header.append(title, toolbar);
  const columns = el('div', null, 'event-dashboard__columns');
  columns.append(list, detail);
  layout.append(header, message, columns);
  root.append(layout);

  function showMessage(text = '') { message.textContent = text; }
  function makeButton(text, action, disabled = false) {
    const button = el('button', text);
    button.type = 'button';
    button.disabled = disabled;
    button.addEventListener('click', action);
    return button;
  }
  async function mutate(path, body = {}) {
    try {
      await accountRequest(path, { method: 'POST', body });
      showMessage('');
      await loadDetail(true);
      await loadEvents();
    } catch (error) { showMessage(error.message); }
  }
  async function loadEvents() {
    try {
      const data = await accountRequest('/api/events');
      const events = Array.isArray(data.events) ? data.events : [];
      list.replaceChildren();
      if (!events.length) list.append(el('p', 'No events are available yet.'));
      for (const [group, states] of [
        ['In progress', ['checkin', 'building', 'locked', 'rounds']],
        ['Upcoming', ['registration']],
        ['Past', ['completed', 'cancelled']],
      ]) {
        const matching = events.filter(event => states.includes(event.status));
        if (!matching.length) continue;
        const section = el('section', null, 'event-dashboard__group');
        section.append(el('h3', group));
        for (const event of matching) {
          const card = el('article', null, 'event-dashboard__event');
          const button = makeButton(event.title, async () => {
            selectedId = event.id;
            history.pushState({ atlasEvent: event.id }, '', `/events/${event.id}`);
            detailRevision = null;
            for (const row of list.querySelectorAll('[aria-current]')) row.removeAttribute('aria-current');
            button.setAttribute('aria-current', 'true');
            await loadDetail(true);
            acquirePollLock();
          });
          button.classList.add('event-dashboard__event-link');
          if (event.id === selectedId) button.setAttribute('aria-current', 'true');
          const summary = [modeName(event.mode), eventStatus(event.status),
            event.entrantCount == null ? null : `${event.entrantCount}${event.settings?.capacity ? `/${event.settings.capacity}` : ''} players`]
            .filter(Boolean).join(' · ');
          card.append(button, el('p', summary));
          section.append(card);
        }
        list.append(section);
      }
      if (!selectedId) detail.replaceChildren();
    } catch (error) { showMessage(error.message); }
  }
  async function loadDetail(force = false) {
    if (!selectedId) return;
    try {
      const data = await accountRequest(`/api/events/${encodeURIComponent(selectedId)}`);
      const event = data.event;
      if (!event) throw Error('Event details are unavailable.');
      if (!force && detailRevision === event.revision) return;
      detailRevision = event.revision;
      renderDetail(event, data.entrants || []);
    } catch (error) {
      if (error.status === 404 && selectedId && atlasAccount()) {
        const form = document.createElement('form');
        form.className = 'atlas-actions';
        const code = document.createElement('input');
        code.setAttribute('aria-label', 'Invite code');
        code.placeholder = 'Invite code';
        code.autocomplete = 'off';
        code.required = true;
        code.maxLength = 128;
        form.append(code, el('button', 'Join with invite'));
        form.addEventListener('submit', submitEvent => {
          submitEvent.preventDefault();
          mutate(`/api/events/${encodeURIComponent(selectedId)}/join`, { inviteCode: code.value.trim() });
        });
        detail.replaceChildren(el('h3', 'Join a private event'), form);
      } else showMessage(error.message);
    }
  }
  function renderDetail(event, entrants) {
    const user = atlasAccount();
    const isAdmin = user?.role === 'admin' || user?.role === 'Admin';
    const joined = entrants.some(player => player.userId === user?.id);
    const self = entrants.find(player => player.userId === user?.id);
    const panel = el('div', null, 'event-dashboard__event-detail');
    const heading = el('h3', event.title);
    const facts = el('dl', null, 'event-dashboard__facts');
    const addFact = (key, value) => { facts.append(el('dt', key), el('dd', value)); };
    addFact('Mode', modeName(event.mode));
    addFact('Status', eventStatus(event.status));
    addFact('Host', event.admin?.name || event.adminName || 'Atlas Admin');
    addFact('Players', `${event.entrantCount ?? entrants.length}${event.settings?.capacity ? ` / ${event.settings.capacity}` : ''}`);
    addFact('Scoring', event.settings?.scoring ? `${event.settings.scoring.win}/${event.settings.scoring.draw}/${event.settings.scoring.loss}` : '3/1/0 points');
    addFact('Round time', `${event.settings?.roundMinutes || event.settings?.round_minutes || 50} minutes`);
    if (event.settings?.buildMinutes || event.settings?.build_minutes) addFact('Build time', `${event.settings.buildMinutes || event.settings.build_minutes} minutes`);
    for (const [key, name] of [['registration', 'Registration deadline'], ['checkin', 'Check-in deadline'], ['building', 'Build deadline']]) {
      const value = event.deadlines?.[key];
      if (value) addFact(name, dateText(value));
    }
    const actions = el('div', null, 'event-dashboard__actions atlas-actions');
    if (!user) actions.append(el('p', 'Sign in to join or manage an event.'));
    else if (!joined && ['registration', 'checkin'].includes(event.status)) {
      actions.append(makeButton('Join event', () => {
        if ((event.access || event.settings?.access) === 'invite') {
          const code = window.prompt('Enter the event invite code');
          if (code == null) return;
          mutate(`/api/events/${encodeURIComponent(event.id)}/join`, { inviteCode: code });
        } else mutate(`/api/events/${encodeURIComponent(event.id)}/join`);
      }));
    }
    if (joined && event.status === 'checkin' && self?.status !== 'checked_in') {
      actions.append(makeButton('Check in', () => mutate(`/api/events/${encodeURIComponent(event.id)}/check-in`)));
    }
    if (joined && ['registered', 'checked_in'].includes(self?.status)
      && ['registration', 'checkin', 'building', 'locked', 'rounds'].includes(event.status)) {
      actions.append(makeButton('Withdraw', () => {
        if (window.confirm('Withdraw from this event? You can rejoin during registration.')) {
          mutate(`/api/events/${encodeURIComponent(event.id)}/withdraw`);
        }
      }));
    }
    if (joined && ['building', 'locked', 'rounds', 'completed'].includes(event.status) && onBuild) {
      actions.append(makeButton(event.mode === 'pack' ? 'Open event packs' : 'Build or submit deck', () => onBuild({ eventId: event.id, mode: event.mode, event })));
    }
    if (isAdmin && event.status === 'checkin') {
      actions.append(makeButton('Start event', () => mutate(`/api/events/${encodeURIComponent(event.id)}/start`, { expectedRevision: event.revision })));
    }
    if (isAdmin && event.status === 'building') {
      actions.append(makeButton('Lock submissions', () => mutate(`/api/events/${encodeURIComponent(event.id)}/lock`, { expectedRevision: event.revision })));
    }
    if (isAdmin && !['completed', 'cancelled'].includes(event.status)) {
      actions.append(makeButton('Cancel event', () => {
        if (!window.confirm('Cancel this event?')) return;
        const reason = window.prompt('Reason for cancelling this event');
        if (reason?.trim()) mutate(`/api/events/${encodeURIComponent(event.id)}/cancel`, { expectedRevision: event.revision, reason: reason.trim() });
      }));
    }
    if (isAdmin && ['registration', 'checkin', 'building'].includes(event.status)) {
      actions.append(makeButton('Extend deadline', () => {
        const value = window.prompt('New deadline in local date and time, for example 2026-12-12T20:00');
        if (!value) return;
        const until = Math.floor(new Date(value).getTime() / 1000);
        if (!Number.isSafeInteger(until)) return showMessage('Enter a valid date and time.');
        const reason = window.prompt('Reason for extending the deadline');
        if (!reason?.trim()) return;
        const deadline = ({ registration: 'registration', checkin: 'checkin', building: 'building' })[event.status];
        mutate(`/api/events/${encodeURIComponent(event.id)}/extend`, { deadline, until, reason: reason.trim() });
      }));
    }
    const roster = el('section', null, 'event-dashboard__roster atlas-fieldset');
    roster.append(el('h4', `Entrants (${entrants.length})`));
    const rosterList = el('ul');
    for (const entrant of entrants) {
      const item = el('li', `${entrant.name} · ${label(entrant.status)}`);
      if (isAdmin && ['registered', 'checked_in'].includes(entrant.status)
        && ['registration', 'checkin', 'building', 'locked', 'rounds'].includes(event.status)) {
        item.append(makeButton('Disqualify', () => {
          const reason = window.prompt(`Reason for disqualifying ${entrant.name}`);
          if (reason?.trim()) mutate(`/api/events/${encodeURIComponent(event.id)}/disqualify`, { userId: entrant.userId, reason: reason.trim() });
        }));
      }
      rosterList.append(item);
    }
    if (!entrants.length) rosterList.append(el('li', 'No entrants yet.'));
    roster.append(rosterList);
    panel.append(heading, facts, actions, roster);
    if (['locked', 'rounds', 'completed'].includes(event.status)) panel.append(renderRounds(event, isAdmin));
    detail.replaceChildren(panel);
  }
  function renderRounds(event, isAdmin) {
    const section = el('section', null, 'event-dashboard__rounds atlas-fieldset');
    section.append(el('h4', 'Rounds and standings'));
    const roundsNode = el('div');
    const standingsNode = el('div');
    section.append(roundsNode, standingsNode);
    async function loadRounds() {
      try {
        const [roundData, standingData] = await Promise.all([
          accountRequest(`/api/events/${encodeURIComponent(event.id)}/rounds`),
          accountRequest(`/api/events/${encodeURIComponent(event.id)}/standings`),
        ]);
        roundsNode.replaceChildren();
        for (const round of roundData.rounds || []) {
          const group = el('section');
          group.append(el('h5', `Round ${round.number} · ${label(round.status)}`));
          for (const match of round.matches || []) {
            const playerId = atlasAccount()?.id;
            const isPlayer = match.player1?.id === playerId || match.player2?.id === playerId;
            const row = el('div', null, `event-dashboard__match${isPlayer ? ' is-current-player' : ''}`);
            const p1 = match.player1?.name || 'Bye';
            const p2 = match.player2?.name || 'Bye';
            const tableNumber = match.table ?? match.matchNumber ?? match.number;
            row.append(el('p', `Table ${tableNumber}: ${p1} vs ${p2} · ${label(match.status)}`));
            const outcome = { winner1: `${p1} won`, winner2: `${p2} won`, forfeit1: `${p1} won by forfeit`,
              forfeit2: `${p2} won by forfeit`, draw: 'Draw', bye: `${p1} received a bye` };
            if (match.result) row.append(el('p', outcome[match.result]));
            if (match.deadline) {
              const countdown = el('time', '', 'event-dashboard__countdown');
              countdown.dateTime = new Date(Number(match.deadline) * 1000).toISOString();
              countdown.dataset.deadline = String(match.deadline);
              row.append(countdown);
            }
            const myReport = (match.reports || []).find(report => report.userId === playerId);
            const otherReport = (match.reports || []).find(report => report.userId !== playerId);
            if (isPlayer && !myReport && ['pending', 'confirmed'].includes(match.status)) {
              const select = document.createElement('select');
              select.setAttribute('aria-label', `Your result for table ${tableNumber}`);
              for (const [value, text] of [['win', 'I won'], ['loss', 'I lost'], ['draw', 'We drew']]) {
                const option = el('option', text); option.value = value; select.append(option);
              }
              row.append(select, makeButton('Report result', async () => {
                await accountRequest(`/api/events/${encodeURIComponent(event.id)}/matches/${round.number}/${tableNumber}/report`, {
                  method: 'POST', body: { expectedRevision: roundData.revision, matchRevision: match.revision, idempotencyKey: crypto.randomUUID(), result: select.value },
                }).then(loadRounds).catch(error => showMessage(error.message));
              }));
            }
            if (isPlayer && otherReport && !myReport && ['pending', 'confirmed'].includes(match.status)) {
              row.append(makeButton(`Confirm ${otherReport.result}`, () => accountRequest(
                `/api/events/${encodeURIComponent(event.id)}/matches/${round.number}/${tableNumber}/confirm`,
                { method: 'POST', body: { expectedRevision: roundData.revision, matchRevision: match.revision, idempotencyKey: crypto.randomUUID() } },
              ).then(loadRounds).catch(error => showMessage(error.message))));
            }
            if (isAdmin && ['disputed', 'expired', 'confirmed', 'final'].includes(match.status)) {
              row.append(makeButton(match.status === 'final' ? 'Correct result' : 'Resolve match', () => {
                const answer = window.prompt('Result: winner1, winner2, draw, forfeit1, or forfeit2');
                if (!['winner1', 'winner2', 'draw', 'forfeit1', 'forfeit2'].includes(answer)) return;
                const reason = window.prompt('Reason for this resolution');
                if (!reason?.trim()) return;
                const hasLaterRounds = (roundData.rounds || []).some(other => other.number > round.number);
                if (hasLaterRounds && !window.confirm('A later round already exists. This correction will not change its pairings. Continue?')) return;
                accountRequest(`/api/events/${encodeURIComponent(event.id)}/matches/${round.number}/${tableNumber}/resolve`, {
                  method: 'POST', body: { expectedRevision: roundData.revision, matchRevision: match.revision,
                    idempotencyKey: crypto.randomUUID(), result: answer, reason: reason.trim(), acknowledgeLaterRounds: hasLaterRounds },
                }).then(loadRounds).catch(error => showMessage(error.message));
              }));
            }
            group.append(row);
          }
          if (isAdmin && round.status === 'open') {
            group.append(makeButton('Extend round deadline', async () => {
              const value = window.prompt('Minutes to extend this round (1–180)', '10');
              const minutes = Number(value);
              if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) return;
              const reason = window.prompt('Reason for extending the round');
              if (!reason?.trim()) return;
              try {
                await accountRequest(`/api/events/${encodeURIComponent(event.id)}/rounds/${round.number}/extend`, {
                  method: 'POST', body: { expectedRevision: roundData.revision, roundRevision: round.revision,
                    idempotencyKey: crypto.randomUUID(), minutes, reason: reason.trim() },
                });
                await loadRounds();
              } catch (error) { showMessage(error.message); }
            }));
          }
          roundsNode.append(group);
        }
        const roundCount = Number(event.settings?.roundCount ?? event.settings?.round_count ?? 1);
        if (isAdmin && ['locked', 'rounds'].includes(event.status) && (roundData.rounds || []).length < roundCount) {
          const proposal = el('section', null, 'event-dashboard__proposal');
          proposal.hidden = true;
          const pairNext = async (acceptConflict = false) => {
            try {
              await accountRequest(`/api/events/${encodeURIComponent(event.id)}/rounds`, {
                method: 'POST', body: { expectedRevision: roundData.revision, idempotencyKey: crypto.randomUUID(), ...(acceptConflict ? { acceptConflict: true } : {}) },
              });
              showMessage('');
              await loadRounds();
            } catch (error) {
              const round = error.data?.proposedRound;
              if (acceptConflict || !round) return showMessage(error.message);
              showMessage('');
              const tables = el('ol');
              for (const { player1, player2, rematch } of round.tables) {
                const matchup = player2 ? `${player1} vs. ${player2}` : `${player1} (bye)`;
                tables.append(el('li', rematch ? `${matchup} (rematch)` : matchup));
              }
              proposal.replaceChildren(el('h5', `Proposed round ${round.number}`), el('p', error.message), tables,
                makeButton('Approve pairings', () => pairNext(true)));
              proposal.hidden = false;
            }
          };
          roundsNode.append(makeButton('Pair next round', () => pairNext()), proposal);
        }
        standingsNode.replaceChildren(el('h5', 'Standings'));
        const table = document.createElement('table');
        const head = document.createElement('thead');
        const tr = document.createElement('tr');
        for (const text of ['Place', 'Player', 'Points', 'OMW%']) tr.append(el('th', text));
        head.append(tr); table.append(head);
        const body = document.createElement('tbody');
        for (const player of standingData.standings || []) {
          const row = document.createElement('tr');
          for (const value of [player.placement ?? '—', player.name, player.matchPoints, `${Math.round((player.omw || 0) * 100)}%`]) row.append(el('td', value));
          body.append(row);
        }
        table.append(body); standingsNode.append(table);
        if (event.status === 'completed') {
          const exports = el('div', null, 'event-dashboard__exports atlas-actions');
          for (const format of ['csv', 'json']) {
            const link = el('a', `Download ${format.toUpperCase()}`);
            link.href = `/api/events/${encodeURIComponent(event.id)}/export.${format}`;
            link.download = `atlas-event-${event.id}.${format}`;
            exports.append(link);
          }
          standingsNode.append(exports);
        }
        if (isAdmin && event.status === 'rounds' && (roundData.rounds || []).length === roundCount && (roundData.rounds || []).every(round => round.status === 'complete')) standingsNode.append(makeButton('Finish event', () => accountRequest(`/api/events/${encodeURIComponent(event.id)}/finish`, {
          method: 'POST', body: { expectedRevision: standingData.revision ?? event.revision, idempotencyKey: crypto.randomUUID() },
        }).then(() => { loadDetail(true); loadEvents(); }).catch(error => showMessage(error.message))));
      } catch (error) { showMessage(error.message); }
    }
    loadRounds();
    return section;
  }
  function createForm() {
    const form = document.createElement('form');
    form.className = 'event-dashboard__create';
    form.append(el('h3', 'Create an event'));
    const titleInput = document.createElement('input');
    titleInput.required = true; titleInput.maxLength = 80; titleInput.placeholder = 'Event title'; titleInput.setAttribute('aria-label', 'Event title');
    const mode = document.createElement('select'); mode.setAttribute('aria-label', 'Mode');
    for (const [value, text] of MODES) { const option = el('option', text); option.value = value; mode.append(option); }
    const access = document.createElement('select'); access.setAttribute('aria-label', 'Access');
    for (const [value, text] of [['public', 'Public'], ['invite', 'Invite only']]) { const option = el('option', text); option.value = value; access.append(option); }
    const capacity = document.createElement('input'); capacity.type = 'number'; capacity.min = '2'; capacity.max = '32'; capacity.value = '32'; capacity.setAttribute('aria-label', 'Capacity');
    const deadline = document.createElement('input'); deadline.type = 'datetime-local'; deadline.required = true; deadline.setAttribute('aria-label', 'Registration deadline');
    const checkinDeadline = document.createElement('input'); checkinDeadline.type = 'datetime-local'; checkinDeadline.required = true; checkinDeadline.setAttribute('aria-label', 'Check-in deadline');
    const rounds = document.createElement('input'); rounds.type = 'number'; rounds.min = '1'; rounds.max = '8'; rounds.value = '3'; rounds.setAttribute('aria-label', 'Number of rounds');
    const buildMinutes = document.createElement('input'); buildMinutes.type = 'number'; buildMinutes.min = '30'; buildMinutes.max = '1440'; buildMinutes.value = '120'; buildMinutes.setAttribute('aria-label', 'Build duration in minutes');
    const roundMinutes = document.createElement('input'); roundMinutes.type = 'number'; roundMinutes.min = '10'; roundMinutes.max = '180'; roundMinutes.value = '50'; roundMinutes.setAttribute('aria-label', 'Minutes per round');
    const packs = document.createElement('input'); packs.type = 'number'; packs.min = '1'; packs.max = '6'; packs.value = '6'; packs.setAttribute('aria-label', 'Limited pack count');
    const resultPolicy = document.createElement('select'); resultPolicy.setAttribute('aria-label', 'Result policy');
    for (const [value, text] of [['confirm', 'Opponent confirms results'], ['host', 'Host resolves results']]) { const option = el('option', text); option.value = value; resultPolicy.append(option); }
    const revealPolicy = document.createElement('select'); revealPolicy.setAttribute('aria-label', 'Deck reveal policy');
    for (const [value, text] of [['none', 'Keep decks private'], ['after_event', 'Reveal after event'], ['public', 'Public decks']]) { const option = el('option', text); option.value = value; revealPolicy.append(option); }
    const status = el('p', '', 'event-dashboard__form-status');
    for (const input of [titleInput, mode, access, capacity, deadline, checkinDeadline, rounds, buildMinutes, roundMinutes, packs, resultPolicy, revealPolicy]) {
      const field = el('label', input.getAttribute('aria-label'));
      field.append(input);
      form.append(field);
    }
    const matchRules = el('details', null, 'event-dashboard__match-rules');
    matchRules.append(el('summary', 'Match scoring'));
    const allowDraws = document.createElement('input');
    allowDraws.type = 'checkbox';
    allowDraws.checked = true;
    const drawsLabel = el('label', 'Allow draws');
    drawsLabel.prepend(allowDraws);
    const scoreInputs = {};
    const scoringFields = el('div', null, 'atlas-actions');
    for (const [key, defaultValue] of [['win', 3], ['draw', 1], ['loss', 0]]) {
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = '100';
      input.value = defaultValue;
      input.required = true;
      const field = el('label', label(key) + ' points');
      field.append(input);
      scoringFields.append(field);
      scoreInputs[key] = input;
    }
    matchRules.append(scoringFields, drawsLabel);
    form.append(matchRules);
    packs.parentElement.hidden = true;
    mode.addEventListener('change', () => { packs.parentElement.hidden = mode.value !== 'pack'; });
    const actions = el('div', null, 'atlas-actions');
    const cancel = makeButton('Cancel', () => form.closest('dialog').close());
    const submit = el('button', 'Create event');
    submit.type = 'submit';
    actions.append(cancel, submit);
    form.append(status, actions);
    if (!/^[a-f0-9]{40}$/.test(catalogSha || '')) {
      submit.disabled = true;
      status.textContent = 'Refresh cards before creating an event.';
    }
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      if (new Date(checkinDeadline.value) <= new Date(deadline.value)) {
        status.textContent = 'Check-in must close after registration.';
        return;
      }
      submit.disabled = true; status.textContent = '';
      try {
        const payload = await accountRequest('/api/events', { method: 'POST', body: {
          title: titleInput.value.trim(), mode: mode.value, access: access.value,
          settings: { capacity: Number(capacity.value), roundCount: Number(rounds.value),
            buildMinutes: Number(buildMinutes.value), roundMinutes: Number(roundMinutes.value), packCount: Number(packs.value),
            resultPolicy: resultPolicy.value, deckRevealPolicy: revealPolicy.value, allowDraws: allowDraws.checked,
            scoring: Object.fromEntries(Object.entries(scoreInputs).map(([key, input]) => [key, Number(input.value)])),
          },
          registrationDeadline: Math.floor(new Date(deadline.value).getTime() / 1000),
          checkinDeadline: Math.floor(new Date(checkinDeadline.value).getTime() / 1000),
          catalogSha,
        }});
        form.closest('dialog').close();
        if (payload.inviteCode) showMessage(`Invite code: ${payload.inviteCode}`);
        if (payload.event?.id) {
          selectedId = payload.event.id;
          history.pushState({ atlasEvent: selectedId }, '', `/events/${selectedId}`);
          detailRevision = null;
          await loadDetail(true);
        }
        await loadEvents();
      } catch (error) { status.textContent = error.message; }
      finally { submit.disabled = false; }
    });
    return form;
  }
  function renderCreate() {
    toolbar.querySelector('.event-dashboard__create-controls')?.remove();
    if (!['admin', 'Admin'].includes(atlasAccount()?.role)) return;
    const controls = el('div', null, 'event-dashboard__create-controls');
    const dialog = el('dialog', null, 'atlas-dialog event-dashboard__create-dialog');
    dialog.setAttribute('aria-label', 'Create an event');
    dialog.append(createForm());
    controls.append(makeButton('Create event', () => dialog.showModal()), dialog);
    toolbar.append(controls);
  }
  async function poll() {
    if (stopped || document.hidden || !atlasAccount() || !selectedId) return schedule(30000);
    if (supportsLocks && !ownsLock) return acquirePollLock();
    try {
      const status = await accountRequest(`/api/events/${encodeURIComponent(selectedId)}/status`);
      const snapshot = status.event || status;
      if (Number.isFinite(status.serverTime)) serverOffset = status.serverTime * 1000 - Date.now();
      failures = 0;
      if (snapshot.revision !== detailRevision) await loadDetail(true);
      if (['completed', 'cancelled'].includes(snapshot.status)) return releasePollLock();
      schedule(30000 + Math.random() * 5000);
    } catch { failures++; schedule(Math.min(120000, 30000 * 2 ** Math.min(failures, 2)) + Math.random() * 3000); }
  }
  function schedule(delay) { clearTimeout(timer); timer = setTimeout(poll, delay); }
  function updateCountdowns() {
    for (const node of layout.querySelectorAll('[data-deadline]')) {
      const remaining = Math.max(0, Number(node.dataset.deadline) * 1000 - (Date.now() + serverOffset));
      if (remaining <= 0) { node.textContent = 'Deadline passed'; continue; }
      const totalSeconds = Math.floor(remaining / 1000);
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      node.textContent = `Time left: ${minutes}:${String(seconds).padStart(2, '0')}`;
    }
  }
  const countdownTimer = setInterval(updateCountdowns, 1000);
  function acquirePollLock() {
    if (stopped || document.hidden || !selectedId || !atlasAccount()) return;
    if (!supportsLocks) { poll(); return; }
    if (lockAttempt || ownsLock) return;
    lockAttempt = true;
    const accountId = atlasAccount().id;
    navigator.locks.request(`atlas-event-status:${accountId}`, { ifAvailable: true }, async lock => {
      lockAttempt = false;
      if (!lock || stopped || document.hidden || !selectedId) {
        if (!document.hidden && selectedId) schedule(12000);
        return;
      }
      ownsLock = true;
      poll();
      await new Promise(resolve => { releaseLock = resolve; });
      releaseLock = null;
      ownsLock = false;
    }).catch(() => { lockAttempt = false; schedule(12000); });
  }
  function releasePollLock() {
    clearTimeout(timer);
    if (releaseLock) releaseLock();
  }
  refresh.addEventListener('click', async () => { await loadEvents(); await loadDetail(true); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releasePollLock();
    else { loadEvents(); loadDetail(true); acquirePollLock(); }
  });
  document.addEventListener('atlas-account-change', () => { releasePollLock(); renderCreate(); loadEvents(); acquirePollLock(); });
  window.addEventListener('popstate', () => {
    selectedId = pathEventId(); detailRevision = null;
    if (selectedId) loadDetail(true); else detail.replaceChildren();
    acquirePollLock();
  });
  renderCreate();
  loadEvents();
  if (selectedId) loadDetail(true);
  acquirePollLock();
  return {
    refresh: async () => { await loadEvents(); await loadDetail(true); },
    destroy() { stopped = true; releasePollLock(); clearInterval(countdownTimer); layout.remove(); },
  };
}
