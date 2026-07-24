// Thumbo.Ai frontend — now using Pollinations.ai (free, no API key, no backend needed)
// for image generation. Everything runs client-side.

const promptInput = document.getElementById('promptInput');
const textInput = document.getElementById('textInput');
const generateBtn = document.getElementById('generateBtn');
const preview = document.getElementById('preview');
const downloadBtn = document.getElementById('downloadBtn');
const regenerateBtn = document.getElementById('regenerateBtn');
const styleButtons = document.querySelectorAll('.style-btn');
const templateCards = document.querySelectorAll('.template-card');
const ideasBtn = document.getElementById('promptSuggestionsBtn');

const PROMPT_IDEAS = [
  'dramatic mountain sunrise, golden hour, cinematic lighting',
  'messy desk with laptop and coffee, top down flat lay',
  'exploding paint splash in slow motion, studio background',
  'cozy bedroom with fairy lights, warm and inviting',
  'underwater coral reef, vivid colors, sunlight rays',
  'city street at night, neon signs, light rain reflections',
  'abstract 3D shapes floating, soft gradient background',
  'open road through desert canyon at dusk'
];

if (ideasBtn) {
  ideasBtn.addEventListener('click', () => {
    const idea = PROMPT_IDEAS[Math.floor(Math.random() * PROMPT_IDEAS.length)];
    promptInput.value = idea;
    promptInput.focus();
  });
}

// --- Shared state ---
let selectedStyle = 'font-bold text-white text-4xl text-3d';
let lastPrompt = '';

// --- Tab switching ---
const tabButtons = document.querySelectorAll('.tool-tab-btn');
const toolPanels = document.querySelectorAll('.tool-panel');

tabButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    tabButtons.forEach((b) => {
      const active = b.dataset.tab === target;
      b.classList.toggle('gradient-bg', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('bg-gray-100', !active);
      b.classList.toggle('text-gray-600', !active);
    });
    toolPanels.forEach((p) => {
      p.classList.toggle('hidden', p.id !== `tool-panel-${target}`);
    });
  });
});

// --- Keyword Ideas Tool ---
const kwInput = document.getElementById('kwInput');
const kwSearchBtn = document.getElementById('kwSearchBtn');
const kwResults = document.getElementById('kwResults');
const kwSourceLabel = document.getElementById('kwSourceLabel');

function fetchYouTubeSuggest(query) {
  return new Promise((resolve, reject) => {
    const callbackName = 'ytSuggestCb_' + Date.now();
    const script = document.createElement('script');
    let settled = false;

    function cleanup() {
      delete window[callbackName];
      if (script.parentNode) script.parentNode.removeChild(script);
    }

    window[callbackName] = (data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      try {
        const list = (data[1] || []).map((item) => (Array.isArray(item) ? item[0] : item));
        if (list.length) resolve(list);
        else reject(new Error('No suggestions returned'));
      } catch (e) {
        reject(e);
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Timed out'));
    }, 4000);

    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error('Request failed'));
    };

    script.src = `https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(query)}&jsonp=${callbackName}`;
    document.body.appendChild(script);
  });
}

async function fetchWikipediaRelated(query) {
  const res = await fetch(
    `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=12&namespace=0&format=json&origin=*`
  );
  if (!res.ok) throw new Error('Related-topics source unavailable');
  const data = await res.json();
  const list = data[1] || [];
  if (!list.length) throw new Error('No related topics found');
  return list;
}

async function getKeywordIdeas(query) {
  try {
    const items = await fetchYouTubeSuggest(query);
    return { source: 'YouTube autocomplete', items };
  } catch (err) {
    const items = await fetchWikipediaRelated(query);
    return { source: 'Related topics', items };
  }
}

function renderKeywordResults(result) {
  kwSourceLabel.textContent = `Source: ${result.source}`;
  kwResults.innerHTML = `
    <div class="flex flex-wrap gap-2">
      ${result.items
        .map(
          (item) => `
        <button class="kw-chip px-3 py-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 rounded-full text-sm transition-colors" data-value="${escapeHtml(item)}">
          ${escapeHtml(item)}
        </button>`
        )
        .join('')}
    </div>
  `;
  kwResults.querySelectorAll('.kw-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      navigator.clipboard?.writeText(chip.dataset.value).catch(() => {});
      chip.classList.add('bg-purple-600', 'text-white');
      const original = chip.textContent;
      chip.textContent = 'Copied!';
      setTimeout(() => {
        chip.classList.remove('bg-purple-600', 'text-white');
        chip.textContent = original;
      }, 900);
    });
  });
}

if (kwSearchBtn) {
  kwSearchBtn.addEventListener('click', async () => {
    const query = kwInput.value.trim();
    if (!query) {
      kwResults.innerHTML = '<p class="text-red-500 text-sm">Enter a topic first.</p>';
      return;
    }
    kwSearchBtn.disabled = true;
    kwSourceLabel.textContent = '';
    kwResults.innerHTML = '<div class="loading-spinner"></div>';
    try {
      const result = await getKeywordIdeas(query);
      renderKeywordResults(result);
    } catch (err) {
      kwResults.innerHTML = `<p class="text-red-500 text-sm">Couldn't fetch suggestions right now. Try again in a moment.</p>`;
    } finally {
      kwSearchBtn.disabled = false;
    }
  });
}


// --- Title SEO Scorer ---
const seoTitleInput = document.getElementById('seoTitleInput');
const seoKeywordInput = document.getElementById('seoKeywordInput');
const seoCheckBtn = document.getElementById('seoCheckBtn');
const seoResults = document.getElementById('seoResults');
const seoTitleCount = document.getElementById('seoTitleCount');

const POWER_WORDS = ['secret', 'ultimate', 'proven', 'easy', 'best', 'mistake', 'mistakes',
  'never', 'always', 'finally', 'stop', 'avoid', 'truth', 'honest', 'shocking',
  'surprising', 'simple', 'free', 'new', 'top', 'worst'];

if (seoTitleInput) {
  seoTitleInput.addEventListener('input', () => {
    seoTitleCount.textContent = seoTitleInput.value.length;
  });
}

function scoreTitle(title, keyword) {
  const checks = [];
  let score = 0;
  const len = title.trim().length;

  // Length check
  if (len >= 40 && len <= 60) {
    checks.push({ pass: true, label: `Good length (${len} characters)`, tip: 'Sits well within the ~40-60 character range YouTube tends to display in full.' });
    score += 25;
  } else if (len > 0 && len < 40) {
    checks.push({ pass: false, label: `Too short (${len} characters)`, tip: 'Aim for 40-60 characters to give search algorithms more to work with.' });
    score += 10;
  } else if (len > 60) {
    checks.push({ pass: false, label: `May get truncated (${len} characters)`, tip: 'Titles over ~60-70 characters can get cut off in search results and suggested videos.' });
    score += 10;
  } else {
    checks.push({ pass: false, label: 'No title entered', tip: 'Type a title to get scored.' });
  }

  // Keyword presence
  if (keyword) {
    const idx = title.toLowerCase().indexOf(keyword.toLowerCase());
    if (idx !== -1 && idx < 25) {
      checks.push({ pass: true, label: 'Keyword appears early', tip: `"${keyword}" shows up near the start of the title, which helps both search and viewer scanning.` });
      score += 25;
    } else if (idx !== -1) {
      checks.push({ pass: false, label: 'Keyword present, but late', tip: `Try moving "${keyword}" earlier in the title.` });
      score += 12;
    } else {
      checks.push({ pass: false, label: 'Keyword not found in title', tip: `Consider including "${keyword}" if it's genuinely relevant.` });
    }
  }

  // ALL CAPS check
  const letters = title.replace(/[^a-zA-Z]/g, '');
  const capsRatio = letters.length ? (letters.replace(/[^A-Z]/g, '').length / letters.length) : 0;
  if (capsRatio < 0.5) {
    checks.push({ pass: true, label: 'Not overusing caps', tip: 'Good — all-caps titles can look spammy and hurt trust.' });
    score += 15;
  } else if (len > 0) {
    checks.push({ pass: false, label: 'Too many capital letters', tip: 'Heavy use of ALL CAPS can look like clickbait spam and may reduce click-through.' });
  }

  // Number or list format
  if (/\d/.test(title)) {
    checks.push({ pass: true, label: 'Includes a number', tip: 'Numbers (e.g. "5 Ways...", "in 2026") tend to boost click-through rate.' });
    score += 15;
  } else {
    checks.push({ pass: false, label: 'No number in title', tip: 'Consider a number if it fits naturally — e.g. "5 Mistakes", "in 10 Minutes".' });
  }

  // Power / curiosity word
  const hasPowerWord = POWER_WORDS.some((w) => title.toLowerCase().includes(w));
  if (hasPowerWord) {
    checks.push({ pass: true, label: 'Uses a curiosity/power word', tip: 'Words like "secret," "mistake," or "proven" tend to draw clicks.' });
    score += 20;
  } else {
    checks.push({ pass: false, label: 'No curiosity/power word', tip: 'Try adding a word like "secret," "mistake," "proven," or "easy" where it fits honestly.' });
  }

  return { score: Math.min(100, Math.round(score)), checks };
}

function renderSeoResults(result) {
  const scoreColor = result.score >= 70 ? 'text-green-600' : result.score >= 40 ? 'text-amber-500' : 'text-red-500';
  const ringColor = result.score >= 70 ? '#16a34a' : result.score >= 40 ? '#f59e0b' : '#ef4444';

  const checksHtml = result.checks.map((c) => `
    <div class="flex items-start gap-3 py-2 border-b border-gray-100 last:border-0">
      <i class="fas ${c.pass ? 'fa-circle-check text-green-500' : 'fa-circle-xmark text-gray-300'} mt-1"></i>
      <div>
        <p class="text-sm font-medium text-gray-800">${escapeHtml(c.label)}</p>
        <p class="text-xs text-gray-500">${escapeHtml(c.tip)}</p>
      </div>
    </div>
  `).join('');

  seoResults.innerHTML = `
    <div class="flex items-center gap-6 mb-6">
      <div class="text-5xl font-bold ${scoreColor}">${result.score}<span class="text-2xl text-gray-300">/100</span></div>
      <div class="flex-1 h-3 bg-gray-100 rounded-full overflow-hidden">
        <div class="h-full rounded-full transition-all" style="width:${result.score}%; background:${ringColor}"></div>
      </div>
    </div>
    <div>${checksHtml}</div>
  `;
}

if (seoCheckBtn) {
  seoCheckBtn.addEventListener('click', () => {
    const title = seoTitleInput.value.trim();
    const keyword = seoKeywordInput.value.trim();
    if (!title) {
      seoResults.innerHTML = '<p class="text-red-500 text-sm">Enter a title first.</p>';
      return;
    }
    renderSeoResults(scoreTitle(title, keyword));
  });
}


styleButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    selectedStyle = btn.dataset.style;
    styleButtons.forEach((b) => b.classList.remove('ring-2', 'ring-purple-500'));
    btn.classList.add('ring-2', 'ring-purple-500');
    const existingText = document.getElementById('thumbText');
    if (existingText) existingText.querySelector('span').className = selectedStyle;
  });
});

templateCards.forEach((card) => {
  card.addEventListener('click', () => {
    promptInput.value = card.dataset.prompt || '';
    textInput.value = card.dataset.text || '';
    promptInput.focus();
  });
});

function buildImageUrl(prompt, seed) {
  const encoded = encodeURIComponent(prompt);
  return `https://image.pollinations.ai/prompt/${encoded}?width=1280&height=720&seed=${seed}&nologo=true`;
}

let isGenerating = false;
let cooldownUntil = 0;

function loadImageWithRetry(prompt, attempt = 1, maxAttempts = 3) {
  return new Promise((resolve, reject) => {
    const seed = Math.floor(Math.random() * 1000000);
    const url = buildImageUrl(prompt, seed);
    const img = new Image();
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      img.onload = img.onerror = null;
      if (attempt < maxAttempts) {
        resolve(loadImageWithRetry(prompt, attempt + 1, maxAttempts));
      } else {
        reject(new Error('The image service is taking too long to respond. Please wait a moment and try again.'));
      }
    }, 20000);

    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(url);
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (attempt < maxAttempts) {
        // Small backoff before retrying, gentler on the free service
        setTimeout(() => {
          resolve(loadImageWithRetry(prompt, attempt + 1, maxAttempts));
        }, 1500 * attempt);
      } else {
        reject(new Error('The image service is busy right now. Please wait about 30 seconds and try again.'));
      }
    };

    img.crossOrigin = 'anonymous';
    img.src = url;
  });
}

async function generateThumbnail() {
  const prompt = promptInput.value.trim();
  const text = textInput.value.trim();

  if (!prompt) {
    alert('Describe the image you want first.');
    return;
  }

  if (isGenerating) return;

  const now = Date.now();
  if (now < cooldownUntil) {
    const waitSec = Math.ceil((cooldownUntil - now) / 1000);
    preview.innerHTML = `
      <div class="text-center px-6">
        <p class="text-gray-600 font-medium">Please wait ${waitSec}s before generating again</p>
        <p class="text-gray-400 text-xs mt-1">This keeps the free image service happy for everyone.</p>
      </div>`;
    return;
  }

  isGenerating = true;
  setLoading(true);
  lastPrompt = prompt;

  try {
    const imageUrl = await loadImageWithRetry(prompt);
    renderPreview(imageUrl, text, selectedStyle);
    downloadBtn.classList.remove('hidden');
    regenerateBtn.classList.remove('hidden');
    cooldownUntil = Date.now() + 3000; // brief cooldown between generations
  } catch (err) {
    preview.innerHTML = `
      <div class="text-center px-6">
        <p class="text-red-500 font-medium mb-1">Generation failed</p>
        <p class="text-gray-500 text-sm">${escapeHtml(err.message)}</p>
      </div>`;
  } finally {
    isGenerating = false;
    setLoading(false);
  }
}

function setLoading(isLoading) {
  generateBtn.disabled = isLoading;
  if (isLoading) {
    generateBtn.innerHTML = '<div class="loading-spinner"></div><span>Generating...</span>';
    preview.innerHTML = '<div class="loading-spinner"></div>';
  } else {
    generateBtn.innerHTML = '<i class="fas fa-sparkles"></i><span>Generate Thumbnail</span>';
  }
}

function renderPreview(imageUrl, text, styleClasses) {
  preview.innerHTML = `
    <img id="thumbImg" src="${imageUrl}" crossorigin="anonymous"
         class="absolute inset-0 w-full h-full object-cover" alt="Generated thumbnail" />
    ${
      text
        ? `<div id="thumbText" class="absolute inset-0 flex items-center justify-center p-6 text-center">
             <span class="${styleClasses}">${escapeHtml(text)}</span>
           </div>`
        : ''
    }
  `;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

generateBtn.addEventListener('click', generateThumbnail);
regenerateBtn.addEventListener('click', generateThumbnail);

downloadBtn.addEventListener('click', async () => {
  if (typeof htmlToImage === 'undefined') {
    alert('Download library did not load. Check your internet connection and refresh.');
    return;
  }
  try {
    const dataUrl = await htmlToImage.toPng(preview, { pixelRatio: 2 });
    const a = document.createElement('a');
    const safeName = (lastPrompt || 'thumbnail').slice(0, 30).replace(/[^a-z0-9]+/gi, '-');
    a.href = dataUrl;
    a.download = `${safeName || 'thumbnail'}.png`;
    a.click();
  } catch (err) {
    console.error('Download error:', err);
    alert('Could not export the image: ' + err.message);
  }
});