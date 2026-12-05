const KV_URL = process.env.KV_REST_API_URL || process.env.STORAGE_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.STORAGE_REST_API_TOKEN;
const RULES_KEY = 'ig_auto_reply_rules';
const IG_ACCOUNT_KEY = 'ig_business_account_id_clean';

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
    const res = await fetch(`${KV_URL}/get/${key}`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` }
    });
    const data = await res.json();
    return data.result ?? null;
  } catch (e) {
    console.error(`讀取 KV (${key}) 失敗:`, e);
    return null;
  }
}

async function kvSet(key, value) {
  if (!KV_URL || !KV_TOKEN) throw new Error('尚未設定 KV 資料庫環境變數');
  const payload = typeof value === 'string' ? value : JSON.stringify(value);
  const res = await fetch(`${KV_URL}/set/${key}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${KV_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  return res.ok;
}

async function getIgAccountId(token) {
  const cached = cleanId(await kvGet(IG_ACCOUNT_KEY));
  if (cached && /^\d+$/.test(cached)) return cached;

  const pagesRes = await fetch(
    `https://graph.facebook.com/v21.0/me/accounts?fields=instagram_business_account&access_token=${encodeURIComponent(token)}`
  );
  const pagesData = await pagesRes.json();
  const pageWithIg = (pagesData.data || []).find(p => p.instagram_business_account?.id);
  if (pageWithIg) {
    const foundId = cleanId(pageWithIg.instagram_business_account.id);
    await kvSet(IG_ACCOUNT_KEY, foundId);
    return foundId;
  }
  return '';
}

async function getRules() {
  const raw = await kvGet(RULES_KEY);
  if (!raw) return [];
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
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

    // 1A. 讀取或儲存貼文規則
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

    // 1B. 讀取 IG 最新貼文清單（使用 EAA 權杖對應的 graph.facebook.com 端點）
    if (action === 'posts' && req.method === 'GET') {
      const token = getCleanToken();
      if (!token) {
        return res.status(400).json({ error: '尚未在 Vercel 環境變數設定 IG_ACCESS_TOKEN' });
      }

      try {
        const igAccountId = await getIgAccountId(token);
        if (!igAccountId) {
          return res.status(400).json({
            error: '無法透過粉絲專頁找到連結的 IG 商業帳號，請確認 EAA 權杖有勾選 pages_show_list 與 instagram_basic 權限。'
          });
        }

        const mediaRes = await fetch(
          `https://graph.facebook.com/v21.0/${igAccountId}/media?fields=id,caption,media_type,permalink,timestamp&limit=20&access_token=${encodeURIComponent(token)}`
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
        const activeRules = allRules.filter(r => r.enabled !== false);

        for (const entry of body.entry || []) {
          const igAccountId = cleanId(entry.id);
          if (igAccountId && /^\d+$/.test(igAccountId)) {
            kvSet(IG_ACCOUNT_KEY, igAccountId).catch(() => {});
          }

          // 【情境 A】貼文下方新留言
          for (const change of entry.changes || []) {
            if (change.field === 'comments' && change.value) {
              const commentId = change.value.id;
              const commentText = (change.value.text || '').toLowerCase();
              const incomingMediaId = change.value.media?.id || '';

              console.log('收到留言 - 貼文 Media ID:', incomingMediaId, '內容:', commentText);

              // 排除自己帳號的留言，避免無限迴圈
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
                // 1. 公開罐頭留言輪播
                const publicList = (matchedRule.publicReplies || []).filter(t => t.trim());
                if (publicList.length > 0) {
                  const randomReply = publicList[Math.floor(Math.random() * publicList.length)];
                  await replyToPublicComment(commentId, randomReply);
                }

                // 2. 發送第一階段私訊（附帶確認按鈕）
                if (matchedRule.askConfirmText) {
                  await sendConfirmPrivateReply(
                    igAccountId,
                    commentId,
                    matchedRule.askConfirmText,
                    `CONFIRM_${matchedRule.id}`
                  );
                }
              }
            }
          }

          // 【情境 B】粉絲在私訊中點擊確認按鈕
          for (const messagingEvent of entry.messaging || []) {
            if (messagingEvent.message && !messagingEvent.message.is_echo) {
              const senderId = messagingEvent.sender.id;
              const payload = messagingEvent.message.quick_reply?.payload || '';
              const msgText = (messagingEvent.message.text || '').trim();

              let confirmedRule = null;
              if (payload.startsWith('CONFIRM_')) {
                const ruleId = payload.replace('CONFIRM_', '');
                confirmedRule = activeRules.find(r => r.id === ruleId);
              } else if (['我已完成', '已完成', '已追蹤', '追蹤了'].some(kw => msgText.includes(kw))) {
                confirmedRule = activeRules[0];
              }

              if (confirmedRule && confirmedRule.finalLinkReply && senderId) {
                await sendFinalLinkMessage(igAccountId, senderId, confirmedRule.finalLinkReply);
              }
            }
          }
        }
      }

      return res.status(200).send('EVENT_RECEIVED');
    } catch (error) {
      console.error('處理 Webhook 發生錯誤:', error);
      return res.status(500).send('Internal Server Error');
    }
  }

  return res.status(405).send('Method Not Allowed');
};

async function replyToPublicComment(commentId, replyText) {
  const token = getCleanToken();
  const url = `https://graph.facebook.com/v21.0/${commentId}/replies`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ message: replyText })
  });
  const data = await response.json();
  if (!response.ok) console.error('公開留言回覆失敗:', data);
}

async function sendConfirmPrivateReply(igAccountId, commentId, text, payload) {
  const token = getCleanToken();
  const url = `https://graph.facebook.com/v21.0/${igAccountId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: {
        text: text,
        quick_replies: [
          {
            content_type: 'text',
            title: '✅ 我已完成，領取連結',
            payload: payload
          }
        ]
      }
    })
  });
  const data = await response.json();
  if (!response.ok) console.error('第一階段私訊發送失敗:', data);
}

async function sendFinalLinkMessage(igAccountId, recipientUserId, finalText) {
  const token = getCleanToken();
  const url = `https://graph.facebook.com/v21.0/${igAccountId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      recipient: { id: recipientUserId },
      message: { text: finalText }
    })
  });
  const data = await response.json();
  if (!response.ok) console.error('最終連結私訊發送失敗:', data);
}
// === END ===
