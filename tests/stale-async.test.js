const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

class Element {
  constructor(id = '') {
    this.id = id;
    this.listeners = {};
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.value = '';
    this.textContent = '';
    this.className = '';
    this._innerHTML = '';
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const add = force === undefined ? !classes.has(name) : force;
        if (add) classes.add(name);
        else classes.delete(name);
        return add;
      },
    };
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(value) {
    this._innerHTML = value;
    this.children = [];
  }

  addEventListener(type, handler) {
    (this.listeners[type] ||= []).push(handler);
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  insertBefore(child) {
    this.children.unshift(child);
    return child;
  }

  querySelectorAll() {
    return this.children;
  }

  querySelector() {
    return null;
  }

  focus() {}

  blur() {}
}

function createHarness() {
  const elements = new Map();
  const timers = new Map();
  const idleCallbacks = [];
  const pendingFetch = [];
  const graphCalls = [];
  const openedImages = [];
  let nextTimer = 0;

  const document = {
    body: new Element('body'),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element(id));
      return elements.get(id);
    },
    createElement: (tag) => new Element(tag),
    addEventListener() {},
    querySelectorAll: () => [],
  };
  const context = vm.createContext({
    document,
    window: {
      location: { search: '', pathname: '/', hash: '' },
      addEventListener() {},
    },
    history: { replaceState() {} },
    maplibregl: { Popup: class { remove() {} } },
    URLSearchParams,
    setTimeout(fn, delay) {
      const id = ++nextTimer;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    fetch(url) {
      return new Promise((resolve) => pendingFetch.push({ url, resolve }));
    },
    console,
  });

  vm.runInContext(fs.readFileSync('app.js', 'utf8'), context);
  context.mapStub = {
    fitBounds() {},
    flyTo() {},
    once(event, callback) {
      idleCallbacks.push(callback);
    },
  };
  vm.runInContext('map = mapStub', context);
  context.openImageInViewer = (id) => openedImages.push(id);
  context.apiFetch = (url) =>
    new Promise((resolve) => graphCalls.push({ url, resolve }));

  return {
    context,
    document,
    graphCalls,
    idleCallbacks,
    openedImages,
    pendingFetch,
    timers,
  };
}

const flushPromises = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function fire(element, type, event = {}) {
  element.listeners[type].forEach((handler) => handler(event));
}

function resolveFetch(request, data) {
  request.resolve({ json: () => Promise.resolve(data) });
}

function runTimer(timers, delay) {
  const entry = [...timers.entries()].find(([, timer]) =>
    timer.delay === delay
  );
  assert.ok(entry, `expected timer with ${delay}ms delay`);
  timers.delete(entry[0]);
  entry[1].fn();
}

test('ignores older geocoder and image responses', async () => {
  const harness = createHarness();
  const { context, document, graphCalls, pendingFetch, timers } = harness;
  const input = document.getElementById('geocoder-input');
  const suggestions = document.getElementById('geocoder-suggestions');

  input.value = 'initial';
  fire(input, 'input');
  runTimer(timers, 300);
  await flushPromises();
  resolveFetch(pendingFetch.shift(), [
    { display_name: 'Existing Result, City' },
  ]);
  await flushPromises();

  input.value = 'older';
  fire(input, 'input');
  runTimer(timers, 300);
  await flushPromises();
  const olderSuggestion = pendingFetch.shift();

  input.value = 'newer';
  fire(input, 'input');
  assert.equal(suggestions.classList.contains('visible'), true);
  assert.match(suggestions.children[0].innerHTML, /Existing Result/);
  runTimer(timers, 300);
  await flushPromises();
  const newerSuggestion = pendingFetch.shift();
  resolveFetch(newerSuggestion, [{ display_name: 'New Result, City' }]);
  await flushPromises();
  resolveFetch(olderSuggestion, [{ display_name: 'Old Result, City' }]);
  await flushPromises();

  assert.match(suggestions.children[0].innerHTML, /New Result/);
  assert.doesNotMatch(suggestions.children[0].innerHTML, /Old Result/);

  context.renderInfoGrid = (container, fields, imageId) => {
    container.textContent = String(imageId);
  };
  context.updateAttribution = () => {};
  vm.runInContext(
    'activeImageId = "old-image"; fetchImageData("old-image")',
    context
  );
  const oldEntity = graphCalls.find((call) => call.url.includes('/old-image?'));
  const oldDetections = graphCalls.find((call) =>
    call.url.includes('/old-image/detections')
  );
  oldEntity.resolve({
    id: 'old-image',
    captured_at: null,
    sequence: 'old-sequence',
  });
  oldDetections.resolve({ data: [{ id: 'old-detection', value: 'old' }] });
  await flushPromises();
  const oldSequence = graphCalls.find((call) =>
    call.url.includes('sequence_id=old-sequence')
  );

  vm.runInContext(
    'activeImageId = "new-image"; fetchImageData("new-image")',
    context
  );
  const newEntity = graphCalls.find((call) => call.url.includes('/new-image?'));
  const newDetections = graphCalls.find((call) =>
    call.url.includes('/new-image/detections')
  );
  newEntity.resolve({
    id: 'new-image',
    captured_at: null,
    sequence: 'new-sequence',
  });
  newDetections.resolve({
    data: [{ id: 'new-detection', value: 'new' }],
  });
  await flushPromises();
  const newSequence = graphCalls.find((call) =>
    call.url.includes('sequence_id=new-sequence')
  );
  newSequence.resolve({
    data: [{ id: 'new-sequence-image' }],
  });
  await flushPromises();

  oldSequence.resolve({
    data: [{ id: 'old-sequence-image' }],
  });
  await flushPromises();

  assert.equal(
    document.getElementById('info-content').textContent,
    'new-image'
  );
  assert.match(
    document.getElementById('detections-content').children[0].innerHTML,
    /new-detectio/
  );
  assert.match(
    document.getElementById('sequence-content').children[0].innerHTML,
    /new-sequence/
  );
});

test('ignores radius-search results for an older selected place', async () => {
  const harness = createHarness();
  const {
    context,
    document,
    graphCalls,
    idleCallbacks,
    openedImages,
    pendingFetch,
    timers,
  } = harness;
  const input = document.getElementById('geocoder-input');

  async function searchFor(query, result) {
    input.value = query;
    fire(input, 'input');
    fire(input, 'keydown', { key: 'Enter', preventDefault() {} });
    await flushPromises();
    resolveFetch(pendingFetch.shift(), [result]);
    await flushPromises();
    runTimer(timers, 950);
    idleCallbacks.shift()();
    await flushPromises();
    return graphCalls.at(-1);
  }

  const olderSearch = await searchFor('first place', {
    display_name: 'First Place, City',
    lon: '1',
    lat: '1',
    boundingbox: ['0', '2', '0', '2'],
  });
  const newerSearch = await searchFor('second place', {
    display_name: 'Second Place, City',
    lon: '3',
    lat: '3',
    boundingbox: ['2', '4', '2', '4'],
  });

  newerSearch.resolve({ data: [{ id: 'new-location-image' }] });
  await flushPromises();
  olderSearch.resolve({ data: [{ id: 'old-location-image' }] });
  await flushPromises();

  assert.deepEqual(openedImages, ['new-location-image']);
});
