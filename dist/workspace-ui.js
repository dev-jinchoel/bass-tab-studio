(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const panes = { practice: 'practiceView', create: 'songBuilder', library: 'savedTabs' };
  const tabIds = { practice: 'studioTabPractice', create: 'studioTabCreate', library: 'studioTabLibrary' };
  let activeView = 'practice';
  let scoreView = 'cards';
  let activity = { active: false, message: '' };
  const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function send(name, detail) {
    if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent(name, { detail }));
  }

  function setView(view, options = {}) {
    if (!panes[view]) return false;
    const changed = activeView !== view;
    activeView = view;
    document.body.dataset.workspaceView = view;
    for (const [key, id] of Object.entries(panes)) {
      const pane = $(id), tab = $(tabIds[key]);
      if (pane) pane.hidden = key !== view;
      if (tab) { tab.setAttribute('aria-selected', String(key === view)); tab.tabIndex = key === view ? 0 : -1; }
    }
    if ($('sectionSidebar')) $('sectionSidebar').hidden = view !== 'practice';
    if (changed) send('bass-workspace-viewchange', { view });
    if (options.focus) $(panes[view])?.focus({ preventScroll: true });
    if (options.scroll !== false && changed) {
      $('studioTop')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    }
    return true;
  }

  function setScoreView(view) {
    scoreView = view === 'full' ? 'full' : 'cards';
    document.body.dataset.scoreView = scoreView;
    $('cardScoreViewBtn')?.setAttribute('aria-pressed', String(scoreView === 'cards'));
    $('fullScoreJumpBtn')?.setAttribute('aria-pressed', String(scoreView === 'full'));
    setView('practice', { scroll: false });
  }

  function refreshScore() {
    const score = window.BassPractice?.getScore?.();
    if (score && $('currentScoreLabel')) $('currentScoreLabel').textContent = score.title || '열린 악보';
    refreshEditor();
  }

  function refreshEditor() {
    const editor = $('noteEditor');
    if ($('editCurrentScoreBtn')) {
      $('editCurrentScoreBtn').disabled = !editor || editor.hidden || activity.active;
      $('editCurrentScoreBtn').title = editor?.hidden ? '음원으로 만든 채보 초안에서 음을 수정할 수 있어요.' : '원곡과 비교하며 음을 수정하세요.';
    }
  }

  function refreshActivity(detail = {}) {
    activity = { ...activity, ...detail };
    const node = $('workspaceActivity');
    if (node) node.hidden = !activity.active;
    if ($('workspaceActivityText')) $('workspaceActivityText').textContent = activity.message || '음원을 분석하고 있어요.';
    if ($('studioBusyBadge')) $('studioBusyBadge').hidden = !activity.active;
    refreshEditor();
  }

  function openEditor() {
    if (!$('noteEditor') || $('noteEditor').hidden || activity.active) return;
    window.BassPracticeTools?.setFocus?.(false);
    setView('practice', { scroll: false });
    setScoreView('cards');
    const state = window.BassPractice?.getState?.();
    if (state?.level && $('editorLevel')) $('editorLevel').value = state.level;
    if (state?.currentBar && $('editorBar')) $('editorBar').value = String(state.currentBar);
    $('editorBar')?.dispatchEvent(new Event('change', { bubbles: true }));
    $('noteEditor').open = true;
    $('noteEditor').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    $('editorLevel')?.focus({ preventScroll: true });
  }

  for (const [view, id] of Object.entries(tabIds)) {
    $(id)?.addEventListener('click', () => setView(view));
  }
  $('studioTabs')?.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const views = Object.keys(panes), current = views.indexOf(activeView);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length;
    event.preventDefault();
    setView(views[index], { scroll: false });
    $(tabIds[views[index]])?.focus();
  });
  document.querySelectorAll('[data-open-workspace]').forEach(button => button.addEventListener('click', () => setView(button.dataset.openWorkspace, { focus: true })));

  $('fullScoreJumpBtn')?.addEventListener('click', () => setScoreView('full'), true);
  $('backToPracticeBtn')?.addEventListener('click', () => setScoreView('cards'), true);
  $('cardScoreViewBtn')?.addEventListener('click', () => {
    setScoreView('cards');
    $('backToPracticeBtn')?.click();
  });
  $('editCurrentScoreBtn')?.addEventListener('click', openEditor);
  $('songSettingsBtn')?.addEventListener('click', () => { if ($('mixerDisclosure')) $('mixerDisclosure').open = true; }, true);
  $('settingsBtn')?.addEventListener('click', () => setScoreView('cards'), true);
  $('sectionList')?.addEventListener('click', event => {
    if (event.target.closest('[data-section]')) setScoreView('cards');
  }, true);
  $('levelTabs')?.addEventListener('click', event => {
    if (event.target.closest('[data-level]')) setScoreView('cards');
  }, true);

  const originalPrint = () => { document.body.dataset.workspacePrint = 'true'; };
  window.addEventListener('beforeprint', originalPrint);
  window.addEventListener('afterprint', () => { delete document.body.dataset.workspacePrint; });
  window.addEventListener('bass-score-loaded', refreshScore);
  window.addEventListener('bass-open-workspace', event => { if (panes[event.detail?.view]) setView(event.detail.view, { focus: true }); });
  window.addEventListener('bass-generation-state', event => refreshActivity(event.detail));
  window.BassGenerator?.subscribe?.(event => {
    if (event.type === 'activity') refreshActivity(event);
    if (event.type === 'editor' || event.type === 'library') refreshScore();
  });

  function openHashTarget() {
    const hash = location.hash;
    if (hash === '#songBuilder') setView('create', { scroll: false });
    else if (hash === '#savedTabs') setView('library', { scroll: false });
    else if (hash === '#fullScoreSection') { setScoreView('full'); }
    else if (['#score', '#practiceSettings', '#songMixer', '#noteEditor'].includes(hash)) {
      setView('practice', { scroll: false });
      if (hash === '#score' || hash === '#practiceSettings' || hash === '#noteEditor') setScoreView('cards');
      if (hash === '#songMixer' && $('mixerDisclosure')) $('mixerDisclosure').open = true;
      if (hash === '#noteEditor' && !$('noteEditor')?.hidden) $('noteEditor').open = true;
    }
  }
  window.addEventListener('hashchange', openHashTarget);
  setView('practice', { scroll: false });
  setScoreView('cards');
  refreshScore();
  refreshActivity(window.BassGenerator?.getActivityState?.() || {});
  openHashTarget();
  window.BassWorkspace = { setView, setScoreView, openEditor, getState: () => ({ view: activeView, scoreView }) };
})();
