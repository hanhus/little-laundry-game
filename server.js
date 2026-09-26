require("dotenv").config();

const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");
const Database = require("better-sqlite3");
const { GoogleGenAI } = require("@google/genai");

// ============================================================
// LITTLE LAUNDRY WEB SERVER
// Render + SQLite + Gemini
// ============================================================

const app = express();

app.use(cors());
app.use(express.json({ limit: "500kb" }));

// ============================================================
// DATABASE - AUTO CREATE DATA DIRECTORY
// ============================================================

const dataDir = path.join(__dirname, "data");

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, {
    recursive: true
  });

  console.log("📁 Created data directory:", dataDir);
}

const dbPath =
  process.env.DB_PATH ||
  path.join(dataDir, "little_laundry.db");

console.log("💾 Database path:", dbPath);

const db = new Database(dbPath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// ============================================================
// DATABASE TABLE
// ============================================================

db.exec(`
  CREATE TABLE IF NOT EXISTS player_saves (
    player_id TEXT PRIMARY KEY,
    save_data TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

console.log("✅ Database ready");

// ============================================================
// GEMINI
// ============================================================

if (!process.env.GEMINI_API_KEY) {
  console.warn(
    "⚠️ GEMINI_API_KEY chưa được cấu hình."
  );
}

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY
    })
  : null;

const PRIMARY_MODEL =
  process.env.GEMINI_MODEL ||
  "gemini-3.5-flash-lite";

const FALLBACK_MODEL =
  process.env.GEMINI_FALLBACK_MODEL ||
  "gemini-3.8-flash";

// ============================================================
// STATIC GAME
// ============================================================

const publicDir =
  path.join(__dirname, "public");

app.use(
  express.static(publicDir)
);

// ============================================================
// HEALTH CHECK
// ============================================================

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    game: "Little Laundry",
    server: "online",
    database: "ready",
    gemini: ai ? "configured" : "missing_key"
  });
});

// ============================================================
// PLAYER SAVE
// ============================================================

app.post("/api/save", (req, res) => {
  try {
    const {
      playerId,
      saveData
    } = req.body || {};

    if (!playerId) {
      return res.status(400).json({
        ok: false,
        error: "missing_player_id"
      });
    }

    if (!saveData) {
      return res.status(400).json({
        ok: false,
        error: "missing_save_data"
      });
    }

    const json =
      JSON.stringify(saveData);

    const stmt = db.prepare(`
      INSERT INTO player_saves
      (
        player_id,
        save_data,
        created_at,
        updated_at
      )
      VALUES
      (
        ?,
        ?,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )

      ON CONFLICT(player_id)
      DO UPDATE SET
        save_data = excluded.save_data,
        updated_at = CURRENT_TIMESTAMP
    `);

    stmt.run(
      String(playerId),
      json
    );

    return res.json({
      ok: true,
      saved: true
    });

  } catch (error) {
    console.error(
      "❌ SAVE ERROR:",
      error
    );

    return res.status(500).json({
      ok: false,
      error: "save_failed"
    });
  }
});

// ============================================================
// PLAYER LOAD
// ============================================================

app.get(
  "/api/load/:playerId",
  (req, res) => {
    try {
      const playerId =
        String(
          req.params.playerId || ""
        );

      if (!playerId) {
        return res.status(400).json({
          ok: false,
          error: "missing_player_id"
        });
      }

      const row = db
        .prepare(`
          SELECT
            save_data,
            updated_at
          FROM player_saves
          WHERE player_id = ?
        `)
        .get(playerId);

      if (!row) {
        return res.json({
          ok: true,
          found: false,
          saveData: null
        });
      }

      let saveData = null;

      try {
        saveData =
          JSON.parse(row.save_data);
      } catch {
        saveData = null;
      }

      return res.json({
        ok: true,
        found: true,
        saveData,
        updatedAt:
          row.updated_at
      });

    } catch (error) {
      console.error(
        "❌ LOAD ERROR:",
        error
      );

      return res.status(500).json({
        ok: false,
        error: "load_failed"
      });
    }
  }
);

// ============================================================
// HELPERS
// ============================================================

function sleep(ms) {
  return new Promise(
    resolve =>
      setTimeout(resolve, ms)
  );
}

function getStatus(error) {
  return (
    error?.status ||
    error?.response?.status ||
    error?.error?.code ||
    null
  );
}

function cleanHistory(history) {
  if (!Array.isArray(history)) {
    return [];
  }

  return history
    .slice(-30)
    .map(message => ({
      role:
        message?.role === "player"
          ? "SHOP"
          : "CUSTOMER",

      text:
        String(
          message?.text || ""
        ).slice(0, 1000)
    }))
    .filter(
      message =>
        message.text.trim()
    );
}

// ============================================================
// GEMINI CALL WITH RETRY + FALLBACK
// ============================================================

async function callGemini(
  prompt,
  systemInstruction
) {
  if (!ai) {
    throw new Error(
      "GEMINI_API_KEY_NOT_CONFIGURED"
    );
  }

  const models = [
    PRIMARY_MODEL,
    FALLBACK_MODEL
  ].filter(
    (model, index, array) =>
      model &&
      array.indexOf(model) === index
  );

  let lastError = null;

  for (const model of models) {
    for (
      let attempt = 1;
      attempt <= 2;
      attempt++
    ) {
      try {
        console.log(
          `🤖 Gemini ${model} | attempt ${attempt}`
        );

        const response =
          await ai.models.generateContent({
            model,

            contents: prompt,

            config: {
              systemInstruction,

              temperature: 1.05,

              maxOutputTokens: 350,

              responseMimeType:
                "application/json",

              responseSchema: {
                type: "object",

                properties: {
                  message: {
                    type: "string"
                  },

                  trustDelta: {
                    type: "integer"
                  },

                  returnIntent: {
                    type: "string",
                    enum: [
                      "yes",
                      "maybe",
                      "no"
                    ]
                  },

                  conversationState: {
                    type: "string",
                    enum: [
                      "active",
                      "ended"
                    ]
                  }
                },

                required: [
                  "message",
                  "trustDelta",
                  "returnIntent",
                  "conversationState"
                ]
              }
            }
          });

        if (!response?.text) {
          throw new Error(
            "EMPTY_GEMINI_RESPONSE"
          );
        }

        console.log(
          `✅ Gemini OK: ${model}`
        );

        return {
          response,
          model
        };

      } catch (error) {
        lastError = error;

        const status =
          getStatus(error);

        console.warn(
          `⚠️ ${model}:`,
          status || error?.message
        );

        if (
          status === 429 ||
          status === 503
        ) {
          if (attempt < 2) {
            await sleep(800);
            continue;
          }

          break;
        }

        throw error;
      }
    }
  }

  throw (
    lastError ||
    new Error(
      "NO_GEMINI_MODEL_AVAILABLE"
    )
  );
}

// ============================================================
// NPC CHAT
// ============================================================

app.post(
  "/api/npc-chat",
  async (req, res) => {
    try {
      const body =
        req.body || {};

      const situation =
        body.situation || {};

      const npc =
        body.npc || {};

      const playerMessage =
        String(
          body.playerMessage || ""
        ).trim();

      if (!playerMessage) {
        return res.status(400).json({
          error:
            "missing_player_message"
        });
      }

      const customerName =
        situation.customerName ||
        npc.name ||
        "Khách";

      const stars =
        Number(
          situation.stars ??
          npc.stars ??
          0
        );

      const originalReview =
        String(
          situation.originalReview ??
          npc.review ??
          ""
        );

      const trust =
        Number(
          situation.trust ??
          npc.trust ??
          50
        );

      const returnIntent =
        String(
          situation.returnIntent ??
          npc.returnIntent ??
          "maybe"
        );

      const history =
        cleanHistory(
          body.history
        );

      const transcript =
        history.length
          ? history
              .map(
                message =>
                  `${message.role}: ${message.text}`
              )
              .join("\n")
          : "(Chưa có hội thoại trước đó.)";

      const facts =
        JSON.stringify(
          {
            customerName,
            stars,
            originalReview,
            trust,
            returnIntent,

            laundryItems:
              situation.laundryItems ??
              null,

            serviceEvents:
              situation.serviceEvents ??
              null,

            serviceResult:
              situation.serviceResult ??
              null
          },
          null,
          2
        );

      // ======================================================
      // NPC SYSTEM PROMPT
      // ======================================================

      const systemInstruction = `
Bạn điều khiển một khách hàng trong game
mô phỏng tiệm giặt Little Laundry.

Khách đang nhắn tin trực tiếp với shop.

Không sử dụng personality cố định.

Không gán khách vào các role cố định như:
friendly, rude, sarcastic, sassy, angry,
natural, khó chiều hay "mỏ hỗn".

Không dùng dialogue tree.
Không chọn câu từ danh sách mẫu.

Hãy đọc toàn bộ tình huống và lịch sử chat
rồi tự quyết định khách phản ứng thế nào.

Khách phải nói giống người Việt nhắn tin thật.

Có thể vui, bình thường, lạnh nhạt,
đùa, cà khịa, nói móc, khó chịu,
bực, cãi lại, xin lỗi, tha thứ,
không tha thứ hoặc kết thúc chat.

Nhưng thái độ phải xuất phát từ ngữ cảnh.

Tin nhắn ngắn của shop như:
"ok"
"ừ"
"ủa"
"hello"
"cảm ơn"
"???"
"ai biết"
"thì v đó"

phải được hiểu dựa trên những gì
hai bên vừa nói trước đó.

Không mặc định tin ngắn là xúc phạm.

Tránh các câu chatbot vô nghĩa như:
"Ừm, tui hiểu ý shop."
"Mình đang nghe nè."
"Oke, nói tiếp đi."
"Ủa, nói vậy rõ hơn đó."
"Vậy tiếp theo shop xử lý sao?"

Không phải tin nhắn nào cũng là câu hỏi.

Khách có thể trả lời rất ngắn:
"Ủa?"
"Rồi?"
"=)))"
"Ờ."
"Trời ơi."
"Biết rồi."

Nếu shop đùa,
khách có thể đùa theo.

Nếu shop cà khịa,
khách có thể cà khịa lại.

Nếu shop xúc phạm,
khách có thể nổi nóng,
mất thiện cảm hoặc kết thúc chat.

Nếu shop xin lỗi hợp lý,
khách có thể dịu xuống.

Không quên những gì vừa nói.
Không hỏi lại chuyện đã được giải thích.
Không tự mâu thuẫn.

Không lặp đi lặp lại cùng:
câu mở đầu,
cách nói,
emoji,
punchline,
câu hỏi.

Độ dài phản hồi thay đổi tự nhiên.

Có thể chỉ 1-3 từ.
Có thể một câu.
Có thể 2-3 câu nếu cần.

Review ban đầu chỉ là bối cảnh.
Không cần nhắc review trong mọi tin.

trustDelta phải từ -8 đến +8.

Tin shop bình thường:
thường gần 0.

Shop xử lý tốt:
có thể tăng.

Shop xúc phạm hoặc xử lý rất tệ:
có thể giảm.

returnIntent:
yes = muốn quay lại
maybe = chưa chắc
no = không muốn quay lại

conversationState:
active = tiếp tục
ended = khách thật sự muốn kết thúc.

Không tự cộng tiền.
Không tự trừ tiền.
Không tự cộng EXP.
Không tự sửa level.
Không tự sửa số sao.
Không tự thêm item.

Chỉ quyết định:
message,
trustDelta,
returnIntent,
conversationState.
`;

      const prompt = `
THÔNG TIN KHÁCH:

${facts}

==============================

LỊCH SỬ CHAT:

${transcript}

==============================

SHOP VỪA NHẮN:

${JSON.stringify(playerMessage)}

==============================

Hãy trả lời như một khách hàng thật.

Chỉ trả JSON hợp lệ.

Không markdown.
Không giải thích.

{
  "message": "tin nhắn khách",
  "trustDelta": 0,
  "returnIntent": "maybe",
  "conversationState": "active"
}
`;

      const {
        response,
        model
      } =
        await callGemini(
          prompt,
          systemInstruction
        );

      const raw =
        String(
          response.text || ""
        ).trim();

      console.log(
        `💬 ${customerName} [${model}]`
      );

      console.log(raw);

      let data;

      try {
        data =
          JSON.parse(raw);
      } catch {
        return res
          .status(502)
          .json({
            error:
              "invalid_gemini_json"
          });
      }

      if (
        typeof data?.message !==
          "string" ||
        !data.message.trim()
      ) {
        return res
          .status(502)
          .json({
            error:
              "empty_gemini_message"
          });
      }

      data.message =
        data.message
          .trim()
          .slice(0, 1000);

      data.trustDelta =
        Math.max(
          -8,
          Math.min(
            8,
            Math.round(
              Number(
                data.trustDelta
              ) || 0
            )
          )
        );

      if (
        ![
          "yes",
          "maybe",
          "no"
        ].includes(
          data.returnIntent
        )
      ) {
        data.returnIntent =
          "maybe";
      }

      if (
        ![
          "active",
          "ended"
        ].includes(
          data.conversationState
        )
      ) {
        data.conversationState =
          "active";
      }

      return res.json({
        message:
          data.message,

        trustDelta:
          data.trustDelta,

        returnIntent:
          data.returnIntent,

        conversationState:
          data.conversationState,

        aiModel:
          model
      });

    } catch (error) {
      console.error("");
      console.error(
        "❌ GEMINI CHAT ERROR"
      );
      console.error(error);
      console.error("");

      const status =
        getStatus(error);

      if (
        status === 429 ||
        status === 503
      ) {
        return res
          .status(503)
          .json({
            error:
              "gemini_temporarily_unavailable"
          });
      }

      return res
        .status(500)
        .json({
          error:
            "gemini_failed"
        });
    }
  }
);

// ============================================================
// FRONTEND FALLBACK
// ============================================================

app.get(/.*/, (req, res) => {
  res.sendFile(
    path.join(
      publicDir,
      "index.html"
    )
  );
});

// ============================================================
// START SERVER
// ============================================================

// QUAN TRỌNG:
// Render tự cung cấp process.env.PORT

const PORT =
  Number(
    process.env.PORT || 8787
  );

app.listen(
  PORT,
  "0.0.0.0",
  () => {
    console.log("");
    console.log(
      "========================================"
    );
    console.log(
      " 🧺 LITTLE LAUNDRY WEB SERVER"
    );
    console.log(
      "========================================"
    );
    console.log(
      `🌐 Port: ${PORT}`
    );
    console.log(
      "💾 SQLite: READY"
    );
    console.log(
      `🤖 Gemini: ${ai ? "READY" : "NO KEY"}`
    );
    console.log(
      `🧠 Primary: ${PRIMARY_MODEL}`
    );
    console.log(
      `🛟 Fallback: ${FALLBACK_MODEL}`
    );
    console.log(
      "🎮 Game: public/index.html"
    );
    console.log(
      "========================================"
    );
    console.log("");
  }
);
