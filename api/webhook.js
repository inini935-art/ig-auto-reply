// ==========================================
// 1. 自訂你的自動回覆規則（未來可直接在此修改）
// ==========================================
const RULES = [
  {
    keyword: '+1', // 觸發關鍵字（不分大小寫）
    replyMessage: '嗨！感謝你的留言 🙌 這是你要的專屬資源連結：https://example.com'
  },
  {
    keyword: '連結',
    replyMessage: '哈囉！你要的連結已經幫你準備好囉 👉 https://example.com'
  },
  {
    keyword: '想知道',
    replyMessage: '謝謝你的興趣！詳細資訊都整理在這邊囉：https://example.com'
  }
];

// ==========================================
// 2. 核心處理程式（無需修改）
// ==========================================
export default async function handler(req, res) {
  const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
  const IG_ACCESS_TOKEN = process.env.IG_ACCESS_TOKEN;

  // 【步驟 A】Meta 後台綁定 Webhook 時的網址驗證 (GET 請求)
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      console.log('Webhook 驗證成功！');
      return res.status(200).send(challenge);
    } else {
      return res.status(403).send('驗證失敗：Token 不符');
    }
  }

  // 【步驟 B】接收 Instagram 留言通知並自動私訊 (POST 請求)
  if (req.method === 'POST') {
    const body = req.body;

    // 確認事件來自 Instagram
    if (body.object === 'instagram') {
      try {
        for (const entry of body.entry || []) {
          const myIgAccountId = entry.id; // 你自己的 IG 商業帳號 ID

          for (const change of entry.changes || []) {
            // 只處理「留言 (comments)」事件
            if (change.field === 'comments') {
              const commentData = change.value;
              const commentId = commentData.id;
              const commentText = (commentData.text || '').trim();
              const senderId = commentData.from?.id;

              // 防呆機制：如果留言者是「你自己」，直接略過（避免無限迴圈）
              if (!senderId || senderId === myIgAccountId) {
                continue;
              }

              // 檢查留言是否包含設定的關鍵字
              const matchedRule = RULES.find(rule =>
                commentText.toLowerCase().includes(rule.keyword.toLowerCase())
              );

              if (matchedRule) {
                console.log(`命中關鍵字 [${matchedRule.keyword}]，準備私訊給 Comment ID: ${commentId}`);
                await sendPrivateReply(myIgAccountId, commentId, matchedRule.replyMessage, IG_ACCESS_TOKEN);
              }
            }
          }
        }
        // 必須在 20 秒內回傳 200 OK 給 Meta，否則 Meta 會以為失敗並重複發送
        return res.status(200).send('EVENT_RECEIVED');
      } catch (error) {
        console.error('處理留言時發生錯誤:', error);
        return res.status(200).send('EVENT_RECEIVED');
      }
    }

    return res.status(404).send('Not Found');
  }

  return res.status(405).send('Method Not Allowed');
}

// 呼叫 Instagram Graph API 發送「留言私訊 (Private Reply)」
async function sendPrivateReply(igUserId, commentId, messageText, accessToken) {
  const url = `https://graph.facebook.com/v21.0/${igUserId}/messages`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: { text: messageText }
    })
  });

  const data = await response.json();
  if (!response.ok) {
    console.error('IG 私訊發送失敗:', JSON.stringify(data));
  } else {
    console.log('IG 私訊發送成功！Message ID:', data.message_id);
  }
}
