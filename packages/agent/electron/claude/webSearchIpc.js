'use strict';

const { CORE_CHANNELS } = require('../../shared/ipcChannels');

/**
 * Web search IPC handler — DuckDuckGo HTML with Bing CN fallback (no API key needed).
 *
 * Returns `{ results, engine, warning?, error? }` so the UI can show clear
 * search feedback instead of silently hanging when a search engine is unreachable.
 */

const DDG_TIMEOUT_MS = 6000;
const BING_TIMEOUT_MS = 7000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDuckDuckGoHtml(html) {
  const results = [];
  const snippetRe = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const urlRe = /class="result__url"[^>]*>([\s\S]*?)<\/a>/g;
  const titleRe = /class="result__a"[^>]*>([\s\S]*?)<\/a>/g;

  let m;
  const snippets = [];
  while ((m = snippetRe.exec(html)) !== null) snippets.push(decodeHtmlEntities(m[1]));
  const urls = [];
  while ((m = urlRe.exec(html)) !== null) urls.push(decodeHtmlEntities(m[1]));
  const titles = [];
  while ((m = titleRe.exec(html)) !== null) titles.push(decodeHtmlEntities(m[1]));

  const max = Math.min(5, Math.max(titles.length, snippets.length));
  for (let i = 0; i < max; i++) {
    const title = titles[i] || '';
    const url = urls[i] || '';
    const snippet = snippets[i] || '';
    if (title || snippet) results.push({ title, url, snippet });
  }
  return results;
}

function parseBingHtml(html) {
  const results = [];
  const blockRe = /<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = blockRe.exec(html)) !== null && results.length < 5) {
    const block = m[1];
    const linkMatch = /<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!linkMatch) continue;
    const url = decodeHtmlEntities(linkMatch[1]);
    const title = decodeHtmlEntities(linkMatch[2]);
    const snippetMatch = /<div[^>]*class="[^"]*\bb_caption\b[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i.exec(block)
      || /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const snippet = snippetMatch ? decodeHtmlEntities(snippetMatch[1]) : '';
    if (title && url && !url.startsWith('javascript:')) {
      results.push({ title, url, snippet });
    }
  }
  return results;
}

async function searchDuckDuckGo(axios, q) {
  const resp = await axios.get(`https://html.duckduckgo.com/html/?q=${q}`, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    timeout: DDG_TIMEOUT_MS,
  });
  const html = typeof resp.data === 'string' ? resp.data : '';
  return parseDuckDuckGoHtml(html);
}

async function searchBingCn(axios, q) {
  const resp = await axios.get(`https://cn.bing.com/search?q=${q}&ensearch=0`, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    timeout: BING_TIMEOUT_MS,
  });
  const html = typeof resp.data === 'string' ? resp.data : '';
  return parseBingHtml(html);
}

function registerWebSearchIpc(ipcMain, { lt, axiosImpl } = {}) {
  ipcMain.handle(CORE_CHANNELS.CHAT_WEB_SEARCH, async (_event, { query }) => {
    if (!query || typeof query !== 'string' || !query.trim()) {
      return { results: [], engine: '' };
    }
    const axios = axiosImpl || require('axios');
    const q = encodeURIComponent(query.trim());
    let ddgError = '';

    // 1. Try DuckDuckGo first (fast 6s cap)
    try {
      const ddgResults = await searchDuckDuckGo(axios, q);
      if (ddgResults.length > 0) {
        return { results: ddgResults, engine: 'duckduckgo' };
      }
    } catch (e) {
      ddgError = e?.code === 'ECONNABORTED' ? 'timeout' : (e?.message || 'failed');
    }

    // 2. Fallback to Bing CN for domestic reachability
    try {
      const bingResults = await searchBingCn(axios, q);
      if (bingResults.length > 0) {
        return {
          results: bingResults,
          engine: 'bing-cn',
          warning: ddgError ? `DuckDuckGo ${ddgError}, switched to Bing CN` : undefined,
        };
      }
      return {
        results: [],
        engine: 'bing-cn',
        warning: ddgError ? `DuckDuckGo ${ddgError}; Bing CN returned 0 results` : 'No results found',
      };
    } catch (e) {
      const bingErr = e?.code === 'ECONNABORTED' ? 'timeout' : (e?.message || 'failed');
      const reason = ddgError ? `DuckDuckGo (${ddgError}) / Bing CN (${bingErr})` : bingErr;
      console.warn('[chat-web-search] all engines failed:', reason);
      return {
        results: [],
        engine: '',
        error: reason || (typeof lt === 'function' ? lt('search.failed') : 'Search failed'),
      };
    }
  });
}

module.exports = {
  registerWebSearchIpc,
  parseDuckDuckGoHtml,
  parseBingHtml,
  decodeHtmlEntities,
};
