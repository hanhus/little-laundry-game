require("dotenv").config();

const path = require("path");
const express = require("express");
const { Pool } = require("pg");
const { GoogleGenAI } = require("@google/genai");

// ============================================================
// LITTLE LAUNDRY WEB SERVER
// Supabase PostgreSQL + Gemini AI
// ============================================================

const app = express();

app.use(express.json({ limit: "2mb" }));

// ============================================================
// CONFIG
// ============================================================

const PORT = Number(process.env.PORT || 8787);

const DATABASE_URL = process.env.DATABASE_URL;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const PRIMARY_MODEL =
  process.env.GEMINI_MODEL ||
  "gemini-2.5-flash";

const FALLBACK_MODEL =
  process.env.GEMINI_FALLBACK_MODEL ||
  "gemini-2.5-flash-lite";

// ============================================================
// CHECK ENVIRONMENT
// ============================================================

if (!DATABASE_URL) {
  console.error("");
  console.error("❌ DATABASE_URL chưa được cấu hình.");
  console.error("Hãy thêm DATABASE_URL vào Render Environment.");
  console.error("");

  process.exit(1);
}

if (!GEMINI_API_KEY) {
  console.warn("");
  console.warn("⚠️ GEMINI_API_KEY chưa được cấu hình.");
  console.warn("Game vẫn chạy nhưng NPC AI sẽ không hoạt động.");
  console.warn("");
}

// ============================================================
// SUPABASE POSTGRESQL
// ============================================================

const pool = new Pool({
  connectionString: DATABASE_URL,

  ssl: {
    rejectUnauthorized: false
  },

  max: 10,

  idleTimeoutMillis: 30000,

  connectionTimeoutMillis: 10000
});

// ============================================================
// DATABASE INITIALIZATION
// ============================================================

async function initDatabase() {
  const client = await pool.connect();

  try {
    console.log("☁️ Connected to Supabase PostgreSQL");

    await client.query(`
      CREATE TABLE IF NOT EXISTS player_saves (
        player_id TEXT PRIMARY KEY,

        shop_name TEXT,

        save_data JSONB
        NOT NULL
        DEFAULT '{}'::jsonb,

        money INTEGER
        DEFAULT 150,

        level INTEGER
        DEFAULT 1,

        exp INTEGER
        DEFAULT 0,

        game_day INTEGER
        DEFAULT 1,

        created_at TIMESTAMPTZ
        DEFAULT NOW(),

        updated_at TIMESTAMPTZ
        DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS
      idx_player_saves_updated_at
      ON player_saves(updated_at);
    `);

    console.log("✅ player_saves table READY");

  } finally {
    client.release();
  }
}

// ============================================================
// GEMINI AI
// ============================================================

const ai = GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: GEMINI_API_KEY
    })
  : null;

// ============================================================
// STATIC GAME
// ============================================================

const publicDir = path.join(
  __dirname,
  "public"
);

app.use(
  express.static(publicDir)
);

// ============================================================
// HEALTH CHECK
// ============================================================

app.get(
  "/api/health",

  async (req, res) => {
    try {
      await pool.query("SELECT 1");

      return res.json({
        ok: true,

        game:
          "Little Laundry",

        server:
          "online",

        database:
          "supabase-postgresql",

        cloudSave:
          "ready",

        gemini:
          ai
            ? "configured"
            : "missing_key"
      });

    } catch (error) {
      console.error(
        "❌ HEALTH DATABASE ERROR:",
        error
      );

      return res
        .status(500)
        .json({
          ok: false,

          server:
            "online",

          database:
            "connection_failed",

          cloudSave:
            "offline"
        });
    }
  }
);

// ============================================================
// CLOUD SAVE
// ============================================================

app.post(
  "/api/save",

  async (req, res) => {
    try {
      const {
        playerId,
        saveData
      } = req.body || {};

      // ------------------------------------------------------
      // VALIDATION
      // ------------------------------------------------------

      if (
        !playerId ||
        typeof playerId !== "string"
      ) {
        return res
          .status(400)
          .json({
            ok: false,
            error:
              "missing_player_id"
          });
      }

      if (
        !saveData ||
        typeof saveData !== "object"
      ) {
        return res
          .status(400)
          .json({
            ok: false,
            error:
              "missing_save_data"
          });
      }

      const cleanPlayerId =
        String(playerId)
          .trim()
          .slice(0, 150);

      if (!cleanPlayerId) {
        return res
          .status(400)
          .json({
            ok: false,
            error:
              "invalid_player_id"
          });
      }

      // ------------------------------------------------------
      // EXTRACT IMPORTANT VALUES
      // ------------------------------------------------------

      const shopName =
        String(
          saveData.shopName ??
          saveData.shop_name ??
          saveData.storeName ??
          "Little Laundry"
        )
          .trim()
          .slice(0, 100);

      let money =
        Number(
          saveData.money ??
          saveData.cash ??
          150
        );

      let level =
        Number(
          saveData.level ??
          1
        );

      let exp =
        Number(
          saveData.exp ??
          saveData.xp ??
          0
        );

      let gameDay =
        Number(
          saveData.gameDay ??
          saveData.day ??
          1
        );

      if (!Number.isFinite(money)) {
        money = 150;
      }

      if (!Number.isFinite(level)) {
        level = 1;
      }

      if (!Number.isFinite(exp)) {
        exp = 0;
      }

      if (!Number.isFinite(gameDay)) {
        gameDay = 1;
      }

      money = Math.round(money);
      level = Math.max(1, Math.round(level));
      exp = Math.max(0, Math.round(exp));
      gameDay = Math.max(1, Math.round(gameDay));

      // ------------------------------------------------------
      // UPSERT SAVE
      // ------------------------------------------------------

      await pool.query(
        `
        INSERT INTO player_saves
        (
          player_id,
          shop_name,
          save_data,
          money,
          level,
          exp,
          game_day,
          created_at,
          updated_at
        )

        VALUES
        (
          $1,
          $2,
          $3::jsonb,
          $4,
          $5,
          $6,
          $7,
          NOW(),
          NOW()
        )

        ON CONFLICT (player_id)

        DO UPDATE SET

          shop_name =
            EXCLUDED.shop_name,

          save_data =
            EXCLUDED.save_data,

          money =
            EXCLUDED.money,

          level =
            EXCLUDED.level,

          exp =
            EXCLUDED.exp,

          game_day =
            EXCLUDED.game_day,

          updated_at =
            NOW()
        `,

        [
          cleanPlayerId,

          shopName,

          JSON.stringify(
            saveData
          ),

          money,

          level,

          exp,

          gameDay
        ]
      );

      console.log(
        `💾 CLOUD SAVE: ${cleanPlayerId}`
      );

      return res.json({
        ok: true,

        saved: true,

        playerId:
          cleanPlayerId,

        storage:
          "supabase",

        savedAt:
          new Date()
            .toISOString()
      });

    } catch (error) {
      console.error("");
      console.error(
        "❌ CLOUD SAVE ERROR"
      );
      console.error(error);
      console.error("");

      return res
        .status(500)
        .json({
          ok: false,
          error:
            "save_failed"
        });
    }
  }
);

// ============================================================
// CLOUD LOAD
// ============================================================

app.get(
  "/api/load/:playerId",

  async (req, res) => {
    try {
      const playerId =
        String(
          req.params.playerId ||
          ""
        )
          .trim()
          .slice(0, 150);

      if (!playerId) {
        return res
          .status(400)
          .json({
            ok: false,
            error:
              "missing_player_id"
          });
      }

      const result =
        await pool.query(
          `
          SELECT

            player_id,

            shop_name,

            save_data,

            money,

            level,

            exp,

            game_day,

            created_at,

            updated_at

          FROM player_saves

          WHERE player_id = $1

          LIMIT 1
          `,

          [playerId]
        );

      if (
        result.rows.length === 0
      ) {
        console.log(
          `🆕 NEW PLAYER: ${playerId}`
        );

        return res.json({
          ok: true,

          found: false,

          playerId,

          saveData: null
        });
      }

      const row =
        result.rows[0];

      console.log(
        `☁️ CLOUD LOAD: ${playerId}`
      );

      return res.json({
        ok: true,

        found: true,

        playerId:
          row.player_id,

        saveData:
          row.save_data,

        meta: {
          shopName:
            row.shop_name,

          money:
            row.money,

          level:
            row.level,

          exp:
            row.exp,

          gameDay:
            row.game_day,

          createdAt:
            row.created_at,

          updatedAt:
            row.updated_at
        }
      });

    } catch (error) {
      console.error("");
      console.error(
        "❌ CLOUD LOAD ERROR"
      );
      console.error(error);
      console.error("");

      return res
        .status(500)
        .json({
          ok: false,

          error:
            "load_failed"
        });
    }
  }
);

// ============================================================
// DELETE SAVE
// Development / reset endpoint
// ============================================================

app.delete(
  "/api/save/:playerId",

  async (req, res) => {
    try {
      const playerId =
        String(
          req.params.playerId ||
          ""
        )
          .trim()
          .slice(0, 150);

      if (!playerId) {
        return res
          .status(400)
          .json({
            ok: false,
            error:
              "missing_player_id"
          });
      }

      const result =
        await pool.query(
          `
          DELETE FROM player_saves

          WHERE player_id = $1
          `,

          [playerId]
        );

      console.log(
        `🗑️ SAVE RESET: ${playerId}`
      );

      return res.json({
        ok: true,

        deleted:
          result.rowCount > 0
      });

    } catch (error) {
      console.error(
        "❌ DELETE SAVE ERROR:",
        error
      );

      return res
        .status(500)
        .json({
          ok: false,
          error:
            "delete_failed"
        });
    }
  }
);

// ============================================================
// GEMINI HELPERS
// ============================================================

function sleep(ms) {
  return new Promise(
    resolve =>
      setTimeout(
        resolve,
        ms
      )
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

// ============================================================
// CLEAN CHAT HISTORY
// ============================================================

function cleanHistory(history) {
  if (
    !Array.isArray(history)
  ) {
    return [];
  }

  return history
    .slice(-40)
    .map(message => {
      const role =
        message?.role === "player" ||
        message?.role === "shop" ||
        message?.role === "user"

          ? "SHOP"

          : "CUSTOMER";

      return {
        role,

        text:
          String(
            message?.text ||
            message?.message ||
            ""
          )
            .trim()
            .slice(0, 1200)
      };
    })
    .filter(
      message =>
        message.text.length > 0
    );
}

// ============================================================
// CALL GEMINI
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
    (
      model,
      index,
      array
    ) =>
      model &&
      array.indexOf(model) ===
        index
  );

  let lastError = null;

  for (
    const model of models
  ) {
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

              temperature: 1.1,

              maxOutputTokens: 400,

              responseMimeType:
                "application/json",

              responseSchema: {
                type:
                  "object",

                properties: {
                  message: {
                    type:
                      "string"
                  },

                  trustDelta: {
                    type:
                      "integer"
                  },

                  returnIntent: {
                    type:
                      "string",

                    enum: [
                      "yes",
                      "maybe",
                      "no"
                    ]
                  },

                  conversationState: {
                    type:
                      "string",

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

        if (
          !response ||
          !response.text
        ) {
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
          `⚠️ Gemini ${model}:`,
          status ||
          error?.message
        );

        // Temporary overload
        if (
          status === 429 ||
          status === 503
        ) {
          if (
            attempt < 2
          ) {
            await sleep(
              900
            );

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
// NPC AI CHAT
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
          body.playerMessage ||
          body.message ||
          ""
        ).trim();

      if (!playerMessage) {
        return res
          .status(400)
          .json({
            error:
              "missing_player_message"
          });
      }

      // ======================================================
      // CUSTOMER DATA
      // ======================================================

      const customerName =
        situation.customerName ||
        npc.name ||
        situation.name ||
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
          situation.review ??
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

      // ======================================================
      // CHAT TRANSCRIPT
      // ======================================================

      const transcript =
        history.length

          ? history
              .map(
                message =>
                  `${message.role}: ${message.text}`
              )
              .join("\n")

          : "(Chưa có hội thoại trước đó.)";

      // ======================================================
      // SITUATION FACTS
      // ======================================================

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
              situation.items ??
              null,

            washingMode:
              situation.washingMode ??
              null,

            dryingMode:
              situation.dryingMode ??
              null,

            serviceEvents:
              situation.serviceEvents ??
              situation.events ??
              null,

            incident:
              situation.incident ??
              null,

            incidentDecision:
              situation.incidentDecision ??
              null,

            serviceResult:
              situation.serviceResult ??
              null,

            damagedItems:
              situation.damagedItems ??
              null,

            compensation:
              situation.compensation ??
              null
          },

          null,

          2
        );

      // ======================================================
      // SYSTEM INSTRUCTION
      // ======================================================

      const systemInstruction = `
Bạn điều khiển một khách hàng trong game
mô phỏng tiệm giặt Little Laundry.

Bạn đang nhắn tin trực tiếp với shop.

MỤC TIÊU QUAN TRỌNG:

Phản hồi phải giống một người Việt thật đang
nhắn tin với một tiệm giặt.

KHÔNG sử dụng personality cố định.

KHÔNG gán khách vào các role cố định như:

friendly
rude
sarcastic
angry
natural
khó chiều
mỏ hỗn

KHÔNG sử dụng dialogue tree.

KHÔNG chọn câu trả lời từ danh sách mẫu.

Hãy đọc:

- tình huống
- review
- dịch vụ khách vừa nhận
- đồ khách mang tới
- sự cố
- cách shop xử lý
- toàn bộ lịch sử chat
- tin nhắn mới nhất của shop

rồi tự quyết định phản ứng.

================================================

NGÔN NGỮ

Khách nói tiếng Việt tự nhiên.

Có thể:

vui
bình thường
ngại
lạnh nhạt
đùa
cà khịa
nói móc
khó chịu
bực
cãi
xin lỗi
tha thứ
không tha thứ
kết thúc cuộc trò chuyện

Nhưng thái độ phải xuất phát từ ngữ cảnh.

================================================

HIỂU TIN NHẮN NGẮN

Các tin như:

ok
ừ
ủa
hello
cảm ơn
???
ai biết
thì v đó
rồi sao
=)))
haha

phải được hiểu dựa trên những gì hai bên
vừa nói.

KHÔNG mặc định tin nhắn ngắn là xúc phạm.

================================================

TRÁNH CHATBOT

Không được liên tục nói những câu máy móc như:

"Ừm, tui hiểu ý shop."

"Mình đang nghe nè."

"Oke, nói tiếp đi."

"Ủa, nói vậy rõ hơn đó."

"Vậy tiếp theo shop xử lý sao?"

Không phải tin nhắn nào cũng phải kết thúc
bằng câu hỏi.

================================================

PHẢN ỨNG

Nếu shop nói chuyện lịch sự,
khách có thể nói chuyện bình thường.

Nếu shop đùa,
khách có thể đùa theo.

Nếu shop cà khịa,
khách có thể cà khịa lại.

Nếu shop trả lời cộc,
khách có thể thấy khó chịu,
hoặc cũng có thể bỏ qua tùy tình huống.

Nếu shop xúc phạm,
khách có thể nổi nóng,
mất thiện cảm hoặc kết thúc chat.

Nếu shop xin lỗi hợp lý,
khách có thể dịu xuống.

Nếu shop xử lý sự cố tốt,
khách có thể ghi nhận.

Nếu shop xử lý tệ,
khách có thể phàn nàn.

================================================

BỘ NHỚ

Không quên những gì vừa nói.

Không hỏi lại chuyện đã được giải thích.

Không tự mâu thuẫn.

Không lặp lại cùng câu mở đầu.

Không lặp emoji liên tục.

Không lặp punchline.

Không liên tục hỏi:

"shop xử lý sao?"

================================================

ĐỘ DÀI

Độ dài phải thay đổi tự nhiên.

Có thể chỉ:

"Ủa?"

"Rồi?"

"=)))"

"Ờ."

"Trời ơi."

"Biết rồi."

Hoặc một câu.

Hoặc 2-3 câu khi tình huống cần giải thích.

================================================

REVIEW

Review ban đầu chỉ là bối cảnh.

Không cần nhắc review trong mọi tin nhắn.

================================================

TRUST

trustDelta nằm trong:

-8 đến +8

Tin nhắn bình thường:
thường khoảng -1 đến +1.

Shop xử lý tốt:
có thể +2 đến +8.

Shop xử lý tệ:
có thể -2 đến -8.

================================================

RETURN INTENT

yes:
khách muốn quay lại.

maybe:
khách chưa chắc.

no:
khách không muốn quay lại.

================================================

CONVERSATION STATE

active:
cuộc trò chuyện vẫn tiếp tục.

ended:
khách thực sự muốn dừng nói chuyện.

================================================

GAME SECURITY

Bạn KHÔNG được tự:

cộng tiền
trừ tiền
cộng EXP
sửa level
sửa ngày
sửa số sao
thêm vật phẩm
xóa vật phẩm
mở khóa máy
mở tầng

Bạn chỉ được quyết định:

message
trustDelta
returnIntent
conversationState
`;

      // ======================================================
      // USER PROMPT
      // ======================================================

      const prompt = `
THÔNG TIN KHÁCH:

${facts}

================================

LỊCH SỬ CHAT:

${transcript}

================================

SHOP VỪA NHẮN:

${JSON.stringify(
  playerMessage
)}

================================

Hãy phản ứng như một khách hàng thật.

Đọc kỹ lịch sử trước khi trả lời.

Không nói như chatbot.

Không bắt buộc phải hỏi lại shop.

Chỉ trả JSON hợp lệ.

Không markdown.

Không giải thích.

FORMAT:

{
  "message": "tin nhắn của khách",
  "trustDelta": 0,
  "returnIntent": "maybe",
  "conversationState": "active"
}
`;

      // ======================================================
      // CALL AI
      // ======================================================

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
          response.text ||
          ""
        ).trim();

      console.log(
        `💬 ${customerName} [${model}]`
      );

      console.log(raw);

      // ======================================================
      // PARSE JSON
      // ======================================================

      let data;

      try {
        data =
          JSON.parse(raw);

      } catch (error) {
        console.error(
          "❌ Invalid Gemini JSON:",
          raw
        );

        return res
          .status(502)
          .json({
            error:
              "invalid_gemini_json"
          });
      }

      // ======================================================
      // VALIDATE MESSAGE
      // ======================================================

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
          .slice(
            0,
            1200
          );

      // ======================================================
      // VALIDATE TRUST
      // ======================================================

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

      // ======================================================
      // VALIDATE RETURN INTENT
      // ======================================================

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

      // ======================================================
      // VALIDATE CONVERSATION
      // ======================================================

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

      // ======================================================
      // RESPONSE
      // ======================================================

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
        "❌ NPC CHAT ERROR"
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

      if (
        String(
          error?.message ||
          ""
        ).includes(
          "GEMINI_API_KEY"
        )
      ) {
        return res
          .status(503)
          .json({
            error:
              "gemini_not_configured"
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

app.get(
  /.*/,

  (req, res) => {
    res.sendFile(
      path.join(
        publicDir,
        "index.html"
      )
    );
  }
);

// ============================================================
// START SERVER
// ============================================================

async function startServer() {
  try {
    console.log("");
    console.log(
      "========================================"
    );
    console.log(
      " 🧺 LITTLE LAUNDRY STARTING..."
    );
    console.log(
      "========================================"
    );

    await initDatabase();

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
          "☁️ Database: SUPABASE POSTGRESQL"
        );

        console.log(
          "💾 Cloud Save: READY"
        );

        console.log(
          `🤖 Gemini: ${
            ai
              ? "READY"
              : "NO KEY"
          }`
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

  } catch (error) {
    console.error("");
    console.error(
      "❌ SERVER START FAILED"
    );
    console.error(error);
    console.error("");

    process.exit(1);
  }
}

// ============================================================
// DATABASE ERROR HANDLER
// ============================================================

pool.on(
  "error",

  error => {
    console.error(
      "❌ PostgreSQL Pool Error:",
      error
    );
  }
);

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

async function shutdown() {
  console.log(
    "🛑 Shutting down..."
  );

  try {
    await pool.end();
  } catch (error) {
    console.error(error);
  }

  process.exit(0);
}

process.on(
  "SIGTERM",
  shutdown
);

process.on(
  "SIGINT",
  shutdown
);

// ============================================================
// GO
// ============================================================

startServer();
