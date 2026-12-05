const KV_URL = process.env.KV_REST_API_URL || process.env.STORAGE_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.STORAGE_REST_API_TOKEN;
const RULES_KEY = 'ig_auto_reply_rules';
const HARDCODED_IG_ID = '17841473546365817';

function getCleanToken() {
  const raw = process.env.IG_ACCESS_TOKEN || '';
  return raw.trim().replace(/^["']|["']$/g, '');
}

function cleanId(val) {
  if (!val) return '';
  return String(val).trim().replace(/^["']+|["']+$/g, '');
}

async function kvGet(key) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const res = await fetch(`${KV_URL}/get/${key}`, { headers: { Authorization: `Bearer ${KV_TOKEN}` }
    });
    const data = await res.json();
    return data.result ?? null;
  } catch (e) {
    console.error(`讀取 KV (${key}) 失敗:`, e); return null; } }  async function kvSet(key, value) { if (!KV_URL \vert{}\vert{} !KV_TOKEN) throw new Error('尚未設定 KV 資料庫環境變數'); const payload = typeof value === 'string' ? value : JSON.stringify(value); const res = await fetch(`${KV_URL}/set/${key}`, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  return res.ok;
}

async function getRules() {
  let raw = await kvGet(RULES_KEY);
  if (!raw) return [];
  try {
    while (typeof raw === 'string') {
      raw = JSON.parse(raw);
    }
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function saveRules(rules) {
  return await kvSet(RULES_KEY, JSON.stringify(rules));
}

module.exports = async function handler(req, res) {
  const action = req.query.action;

  // === 1. 管理後台 API（讀取/儲存規則 & 抓取 IG 貼文） ===
  if (action === 'rules' || action === 'posts') {
    const adminPwd = process.env.ADMIN_PASSWORD;
    const providedPwd = req.headers['x-admin-password'];

    if (!adminPwd || providedPwd !== adminPwd) {
      return res.status(401).json({ error: '管理密碼錯誤或尚未在 Vercel 設定 ADMIN_PASSWORD' });
    }

    if (action === 'rules') {
      if (req.method === 'GET') {
        const rules = await getRules();
        return res.status(200).json({ rules });
      }
      if (req.method === 'POST') {
        const { rules } = req.body;
        if (!Array.isArray(rules)) {
          return res.status(400).json({ error: '資料格式錯誤' });
        }
        await saveRules(rules);
        return res.status(200).json({ success: true });
      }
    }

    if (action === 'posts' && req.method === 'GET') {
      const token = getCleanToken();
      if (!token) {
        return res.status(400).json({ error: '尚未在 Vercel 環境變數設定 IG_ACCESS_TOKEN' });
      }

      try {
        const mediaRes = await fetch(
          `https://graph.facebook.com/v21.0/${HARDCODED_IG_ID}/media?fields=id,caption,media_type,permalink,timestamp&limit=20&access_token=${encodeURIComponent(token)}`
        );
        const mediaData = await mediaRes.json();
        if (!mediaRes.ok) {
          return res.status(400).json({ error: mediaData.error?.message || '無法讀取貼文清單' });
        }
        return res.status(200).json({ posts: mediaData.data || [] });
      } catch (err) {
        return res.status(500).json({ error: '讀取 IG 貼文發生錯誤' });
      }
    }
  }

  // === 2. Meta Webhook 網址驗證 (GET) ===
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('驗證失敗：Token 不符');
  }

  // === 3. 接收 IG 留言與私訊確認互動 (POST) ===
  if (req.method === 'POST') {
    try {
      const body = req.body;

      if (body.object === 'instagram') {
        const allRules = await getRules();
        const activeRules = allRules.filter(r => r && r.enabled !== false);

        for (const entry of body.entry || []) {
          const igAccountId = cleanId(entry.id) || HARDCODED_IG_ID;

          // 【情境 A】貼文下方新留言
          for (const change of entry.changes || []) {
            if (change.field === 'comments' && change.value) {
              const commentId = change.value.id;
              const commentText = (change.value.text || '').toLowerCase();
              const incomingMediaId = change.value.media?.id || '';

              console.log('收到留言 - 貼文 Media ID:', incomingMediaId, '內容:', commentText);

              if (change.value.from && cleanId(change.value.from.id) === igAccountId) {
                continue;
              }

              const matchedRule = activeRules.find(rule => {
                const mediaMatch = !rule.mediaId || rule.mediaId === incomingMediaId;
                const keywordMatch = (rule.keywords || []).some(kw =>
                  kw.trim() && commentText.includes(kw.trim().toLowerCase())
                );
                return mediaMatch && keywordMatch;
              });

              if (matchedRule && commentId) {
                const publicList = (matchedRule.publicReplies || []).filter(t => t.trim());
                if (publicList.length > 0) {
                  const randomReply = publicList[Math.floor(Math.random() * publicList.length)];
                  await replyToPublicComment(commentId, randomReply);
                }

                if (matchedRule.askConfirmText) {
                  await sendConfirmPrivateReply(
                    igAccountId,
                    commentId,
                    matchedRule.askConfirmText,
                    `CONFIRM_${matchedRule.id}` ); } } } }  // 【情境 B】粉絲在私訊中點擊確認按鈕 for (const messagingEvent of entry.messaging \vert{}\vert{} []) { if (messagingEvent.message && !messagingEvent.message.is_echo) { const senderId = messagingEvent.sender.id; const payload = messagingEvent.message.quick_reply?.payload \vert{}\vert{} ''; const msgText = (messagingEvent.message.text \vert{}\vert{} '').trim();  let confirmedRule = null; if (payload.startsWith('CONFIRM_')) { const ruleId = payload.replace('CONFIRM_', ''); confirmedRule = activeRules.find(r => r.id === ruleId); } else if (['我已完成', '已完成', '已追蹤', '追蹤了'].some(kw => msgText.includes(kw))) { confirmedRule = activeRules[0]; }  if (confirmedRule && confirmedRule.finalLinkReply && senderId) { await sendFinalLinkMessage(igAccountId, senderId, confirmedRule.finalLinkReply); } } } } }  return res.status(200).send('EVENT_RECEIVED'); } catch (error) { console.error('處理 Webhook 發生錯誤:', error); return res.status(500).send('Internal Server Error'); } }  return res.status(405).send('Method Not Allowed'); };  async function replyToPublicComment(commentId, replyText) { const token = getCleanToken(); const url = `https://graph.facebook.com/v21.0/${commentId}/replies`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: replyText }) }); const data = await response.json(); if (!response.ok) console.error('公開留言回覆失敗:', data); }  async function sendConfirmPrivateReply(igAccountId, commentId, text, payload) { const token = getCleanToken(); const url = `https://graph.facebook.com/v21.0/${igAccountId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text: text, quick_replies: [ { content_type: 'text', title: '✅ 我已完成，領取連結', payload: payload } ] } }) }); const data = await response.json(); if (!response.ok) console.error('第一階段私訊發送失敗:', data); }  async function sendFinalLinkMessage(igAccountId, recipientUserId, finalText) { const token = getCleanToken(); const url = `https://graph.facebook.com/v21.0/${igAccountId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient: { id: recipientUserId }, message: { text: finalText } }) }); const data = await response.json(); if (!response.ok) console.error('最終連結私訊發送失敗:', data); } // === END === ```  *Verification:* GitHub 上的 `api/webhook.js` 最後一行顯示 `// === END ===` 並已儲存。 </Step> <Step subtitle="30 秒" title="更新 public/index.html（確保前端永遠把 rules 解析為標準陣列）"> 1. 前往 GitHub 的 **`ig-auto-reply`** → **`public`** → **`index.html`**，點擊右上角「**鉛筆圖示（Edit this file）**」。 2. 全選刪除舊內容，貼上下方完整程式碼（保留你要的純下拉選單＋第 3～6 項預設文案與必填驗證）後點擊 **Commit changes**：  ```html <!DOCTYPE html> <html lang="zh-TW"> <head> <meta charset="UTF-8" /> <meta name="viewport" content="width=device-width, initial-scale=1.0" /> <title>IG 自動回覆控制中心</title> <script src="https://cdn.tailwindcss.com"></script> </head> <body class="bg-slate-50 text-slate-800 min-h-screen"> <!-- 登入畫面 --> <div id="loginBox" class="max-w-md mx-auto mt-24 bg-white p-8 rounded-2xl shadow-sm border border-slate-200"> <h1 class="text-2xl font-bold text-slate-900 mb-2">IG 自動回覆控制中心</h1> <p class="text-sm text-slate-500 mb-6">請輸入在 Vercel 設定的管理密碼（ADMIN_PASSWORD）</p> <input id="pwdInput" type="password" placeholder="輸入管理密碼..." class="w-full px-4 py-2.5 border border-slate-300 rounded-xl mb-4 focus:outline-none focus:ring-2 focus:ring-pink-500" /> <button onclick="login()" class="w-full bg-gradient-to-r from-pink-500 to-purple-600 text-white font-semibold py-2.5 rounded-xl hover:opacity-95 transition">進入控制中心</button> <p id="loginErr" class="text-red-500 text-sm mt-3 hidden"></p> </div>  <!-- 主管理介面 --> <div id="mainApp" class="max-w-4xl mx-auto py-10 px-4 hidden"> <div class="flex flex-wrap items-center justify-between gap-4 mb-8"> <div> <h1 class="text-2xl font-bold text-slate-900">IG 貼文自動回覆與導流設定</h1> <p class="text-sm text-slate-500 mt-1">支援一鍵載入 IG 貼文、公開罐頭留言輪播、兩段式私訊確認給連結</p> </div> <div class="flex gap-2"> <button onclick="logout()" class="px-4 py-2.5 text-sm rounded-xl border border-slate-300 text-slate-600 hover:bg-slate-100">登出</button> <button onclick="openModal()" class="bg-pink-600 hover:bg-pink-700 text-white font-medium px-5 py-2.5 rounded-xl shadow-sm transition">+ 新增貼文規則</button> </div> </div>  <div id="rulesList" class="space-y-4"></div> </div>  <!-- 新增/編輯規則彈窗 --> <div id="ruleModal" class="fixed inset-0 bg-black/50 hidden items-start justify-center p-4 z-50 overflow-y-auto"> <div class="bg-white rounded-2xl max-w-2xl w-full p-6 md:p-7 shadow-xl my-6"> <div class="flex items-center justify-between border-b pb-3 mb-4"> <h2 id="modalTitle" class="text-xl font-bold text-slate-900">新增自動回覆規則</h2> <button onclick="closeModal()" class="text-slate-400 hover:text-slate-600 text-2xl leading-none">&times;</button> </div> <input type="hidden" id="editId" />  <div class="space-y-4 text-sm"> <div> <label class="block font-semibold mb-1">1. 規則名稱（方便自己辨識）</label> <input id="ruleName" type="text" placeholder="例如：東京自由行攻略貼文" class="w-full px-3.5 py-2 border border-slate-300 rounded-lg" /> </div>  <div> <div class="flex items-center justify-between mb-1"> <label class="font-semibold">2. 指定貼文（僅從下拉選單選取，留空代表全貼文通用）</label> <button type="button" onclick="loadIgPosts()" id="loadPostsBtn" class="text-xs bg-purple-50 text-purple-700 hover:bg-purple-100 px-2.5 py-1 rounded-md font-medium">🔄 重新載入貼文清單</button> </div> <select id="postSelector" class="w-full px-3.5 py-2 border border-slate-300 rounded-lg bg-slate-50 text-slate-800 focus:outline-none focus:ring-2 focus:ring-pink-500"> <option value="">-- 全部貼文通用（不指定單一貼文） --</option> </select> <p id="postLoadMsg" class="text-xs text-slate-400 mt-1">已隱藏純數字欄位避免誤觸，請直接從上方下拉選單切換指定貼文。</p> </div>  <div> <label class="block font-semibold mb-1">3. 觸發關鍵字 <span class="text-red-500">*必填</span>（多個關鍵字請用逗號隔開）</label> <input id="keywords" type="text" required class="w-full px-3.5 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-pink-500" /> </div>  <div> <label class="block font-semibold mb-1">4. 貼文下方公開罐頭回覆 <span class="text-red-500">*必填</span>（每行一句，系統隨機挑一句回覆拉高觸及）</label> <textarea id="publicReplies" rows="3" required class="w-full px-3.5 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-pink-500"></textarea> </div>  <div> <label class="block font-semibold mb-1">5. 第一階段私訊 <span class="text-red-500">*必填</span>（請對方確認已完成，系統自動附上「✅ 我已完成，領取連結」按鈕）</label> <textarea id="askConfirmText" rows="3" required class="w-full px-3.5 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-pink-500"></textarea> </div>  <div> <label class="block font-semibold mb-1">6. 第二階段私訊 <span class="text-red-500">*必填</span>（粉絲點擊確認按鈕後，真正發送的資訊與連結）</label> <textarea id="finalLinkReply" rows="3" required class="w-full px-3.5 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-pink-500"></textarea> </div> </div>  <div class="flex justify-end gap-3 mt-6 pt-4 border-t"> <button onclick="closeModal()" class="px-4 py-2 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50">取消</button> <button onclick="saveRule()" class="px-5 py-2 rounded-lg bg-pink-600 text-white font-semibold hover:bg-pink-700">儲存並立即生效</button> </div> </div> </div>  <script> let password = localStorage.getItem('ig_admin_pwd') \vert{}\vert{} ''; let rules = []; let cachedPosts = [];  const DEFAULTS = { keywords: '+1, 路線, 連結', publicReplies: '已私訊你囉！請去查看訊息匣（沒看到記得點陌生訊息）✨\n傳給你囉！快去私訊收件匣看看吧 📩\n收到！資訊已經幫你送到私訊囉 👇', askConfirmText: '哈囉！感謝留言 💛 請確認你已經「追蹤帳號」並「按讚貼文」，點擊下方按鈕我就立刻把專屬連結傳給你！', finalLinkReply: '太棒了！這是你要的專屬整理與連結 👉 https://...' };  function normalizeRules(raw) { let parsed = raw; try { while (typeof parsed === 'string') { parsed = JSON.parse(parsed); } } catch (e) { return []; } return Array.isArray(parsed) ? parsed : []; }  if (password) { document.getElementById('pwdInput').value = password; login(); }  async function login() { const pwd = document.getElementById('pwdInput').value.trim(); if (!pwd) return; const res = await fetch('/api/webhook?action=rules', { headers: { 'x-admin-password': pwd } }); if (res.ok) { password = pwd; localStorage.setItem('ig_admin_pwd', pwd); const data = await res.json(); rules = normalizeRules(data.rules); document.getElementById('loginBox').classList.add('hidden'); document.getElementById('mainApp').classList.remove('hidden'); renderRules(); loadIgPosts(); } else { const err = document.getElementById('loginErr'); err.textContent = '密碼錯誤，請確認 Vercel 環境變數 ADMIN_PASSWORD'; err.classList.remove('hidden'); } }  function logout() { localStorage.removeItem('ig_admin_pwd'); location.reload(); }  async function loadIgPosts(selectedId = null) { const btn = document.getElementById('loadPostsBtn'); const msg = document.getElementById('postLoadMsg'); const selector = document.getElementById('postSelector'); const currentVal = selectedId !== null ? selectedId : selector.value;  btn.textContent = '載入中...'; btn.disabled = true;  try { const res = await fetch('/api/webhook?action=posts', { headers: { 'x-admin-password': password } }); const data = await res.json(); if (!res.ok) { msg.textContent = '讀取失敗：' + (data.error \vert{}\vert{} '請確認權杖權限'); msg.className = 'text-xs text-red-500 mt-1'; } else { cachedPosts = Array.isArray(data.posts) ? data.posts : []; renderPostOptions(currentVal); msg.textContent = `已載入最近 ${cachedPosts.length} 篇貼文，請從上方下拉選單點選（不可手動修改數字）。`;
          msg.className = 'text-xs text-emerald-600 mt-1';
        }
      } catch (e) {
        msg.textContent = '連線失敗，請稍後再試';
      } finally {
        btn.textContent = '🔄 重新載入貼文清單';
        btn.disabled = false;
      }
    }

    function renderPostOptions(selectedId = '') {
      const selector = document.getElementById('postSelector');
      let optionsHtml = '<option value="">-- 全部貼文通用（不指定單一貼文） --</option>' +
        cachedPosts.map(p => {
          const title = (p.caption || '無文字貼文').replace(/\n/g, ' ').slice(0, 32);
          const date = p.timestamp ? p.timestamp.slice(0, 10) : '';
          return `<option value="${p.id}">[${date}] ${title}... (ID:${p.id})</option>`;
        }).join('');

      if (selectedId && !cachedPosts.some(p => p.id === selectedId)) {
        optionsHtml += `<option value="${selectedId}">[已指定貼文] ID: ${selectedId}</option>`;
      }

      selector.innerHTML = optionsHtml;
      selector.value = selectedId || '';
    }

    function renderRules() {
      rules = normalizeRules(rules);
      const container = document.getElementById('rulesList');
      if (rules.length === 0) {
        container.innerHTML = '<div class="bg-white p-10 rounded-2xl border border-dashed border-slate-300 text-center text-slate-500">目前還沒有設定任何規則，點擊右上角「+ 新增貼文規則」開始建立！</div>';
        return;
      }
      container.innerHTML = rules.map(r => `
        <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2.5 py-0.5 text-xs font-semibold rounded-full ${r.enabled !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}">
                ${r.enabled !== false ? '運作中' : '已暫停'}
              </span>
              <h3 class="font-bold text-lg text-slate-900">${r.name || '未命名規則'}</h3>
              <span class="text-xs text-slate-500 bg-slate-100 px-2 py-0.5 rounded">${r.mediaId ? '指定貼文: ' + r.mediaId : '全貼文通用'}</span>
            </div>
            <p class="text-sm text-slate-600">關鍵字：${(r.keywords || []).map(k => `<span class="inline-block bg-pink-50 text-pink-700 px-2 py-0.5 rounded font-medium mr-1">${k}</span>`).join('')}</p>
            <p class="text-xs text-slate-500 truncate max-w-xl">最終連結回覆：${r.finalLinkReply || ''}</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button onclick="toggleRule('${r.id}')" class="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 hover:bg-slate-50">
              ${r.enabled !== false ? '暫停' : '啟用'}
            </button>
            <button onclick="editRule('${r.id}')" class="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700">編輯</button>
            <button onclick="deleteRule('${r.id}')" class="px-3 py-1.5 text-xs font-medium rounded-lg bg-red-50 hover:bg-red-100 text-red-600">刪除</button>
          </div>
        </div>
      `).join('');
    }

    function openModal(rule = null) {
      document.getElementById('editId').value = rule ? rule.id : '';
      document.getElementById('modalTitle').textContent = rule ? '編輯自動回覆規則' : '新增自動回覆規則';
      document.getElementById('ruleName').value = rule ? (rule.name || '') : '';

      const targetMediaId = rule ? (rule.mediaId || '') : '';
      renderPostOptions(targetMediaId);
      if (cachedPosts.length === 0) {
        loadIgPosts(targetMediaId);
      }

      document.getElementById('keywords').value = rule ? (rule.keywords || []).join(', ') : DEFAULTS.keywords;
      document.getElementById('publicReplies').value = rule ? (rule.publicReplies || []).join('\n') : DEFAULTS.publicReplies;
      document.getElementById('askConfirmText').value = rule ? (rule.askConfirmText || '') : DEFAULTS.askConfirmText;
      document.getElementById('finalLinkReply').value = rule ? (rule.finalLinkReply || '') : DEFAULTS.finalLinkReply;

      document.getElementById('ruleModal').classList.remove('hidden');
      document.getElementById('ruleModal').classList.add('flex');
    }

    function closeModal() {
      document.getElementById('ruleModal').classList.add('hidden');
      document.getElementById('ruleModal').classList.remove('flex');
    }

    function editRule(id) {
      rules = normalizeRules(rules);
      const r = rules.find(item => item.id === id);
      if (r) openModal(r);
    }

    async function saveRule() {
      rules = normalizeRules(rules);
      const keywordsRaw = document.getElementById('keywords').value.trim();
      const publicRaw = document.getElementById('publicReplies').value.trim();
      const askConfirmText = document.getElementById('askConfirmText').value.trim();
      const finalLinkReply = document.getElementById('finalLinkReply').value.trim();

      if (!keywordsRaw || !publicRaw || !askConfirmText || !finalLinkReply) {
        alert('請確認第 3 至第 6 項必填欄位皆已填寫完整！');
        return;
      }

      const id = document.getElementById('editId').value || Date.now().toString();
      const newRule = {
        id,
        enabled: true,
        name: document.getElementById('ruleName').value.trim(),
        mediaId: document.getElementById('postSelector').value,
        keywords: keywordsRaw.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        publicReplies: publicRaw.split('\n').map(s => s.trim()).filter(Boolean),
        askConfirmText,
        finalLinkReply
      };

      const idx = rules.findIndex(r => r.id === id);
      if (idx >= 0) {
        newRule.enabled = rules[idx].enabled;
        rules[idx] = newRule;
      } else {
        rules.unshift(newRule);
      }
      await syncToServer();
      closeModal();
    }

    async function toggleRule(id) {
      rules = normalizeRules(rules);
      const r = rules.find(item => item.id === id);
      if (r) {
        r.enabled = r.enabled === false;
        await syncToServer();
      }
    }

    async function deleteRule(id) {
      if (!confirm('確定要刪除這條規則嗎？')) return;
      rules = normalizeRules(rules).filter(item => item.id !== id);
      await syncToServer();
    }

    async function syncToServer() {
      const res = await fetch('/api/webhook?action=rules', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': password
        },
        body: JSON.stringify({ rules })
      });
      if (res.ok) {
        renderRules();
      } else {
        alert('儲存失敗，請檢查網路或資料庫設定');
      }
    }
  </script>
</body>
</html>
