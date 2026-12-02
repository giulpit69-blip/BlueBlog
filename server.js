const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { randomUUID, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");
const Busboy = require("busboy");
const scryptAsync = promisify(scrypt);

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const FRONT_DIR = path.join(PUBLIC_DIR, "front");
const DATA_DIR = path.join(ROOT, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const PORT = Number(process.env.PORT || 3000);
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const MAX_FILES = 4;
const MAX_AVATAR_SIZE = 5 * 1024 * 1024;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_HASH_BYTES = 64;
const DUMMY_PASSWORD_SALT = "blueblog-login-timing-salt";

const FILE_TYPES = {
  ".png": { mime: "image/png", kind: "image" },
  ".jpg": { mime: "image/jpeg", kind: "image" },
  ".jpeg": { mime: "image/jpeg", kind: "image" },
  ".gif": { mime: "image/gif", kind: "image" },
  ".webp": { mime: "image/webp", kind: "image" },
  ".mp4": { mime: "video/mp4", kind: "video" },
  ".webm": { mime: "video/webm", kind: "video" },
  ".mov": { mime: "video/quicktime", kind: "video" },
  ".pdf": { mime: "application/pdf", kind: "file" },
  ".txt": { mime: "text/plain", kind: "file" },
  ".csv": { mime: "text/csv", kind: "file" },
  ".doc": { mime: "application/msword", kind: "file" },
  ".docx": { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "file" },
  ".xls": { mime: "application/vnd.ms-excel", kind: "file" },
  ".xlsx": { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "file" },
  ".ppt": { mime: "application/vnd.ms-powerpoint", kind: "file" },
  ".pptx": { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "file" },
  ".zip": { mime: "application/zip", kind: "file" }
};
const AVATAR_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp"
};
const DEFAULT_AVATAR_URL = "/images/IconProfile.png";

const SUGGESTIONS = [
  { name: "Emma Laurent", handle: "emma_lit", avatar: "E", avatarClass: "avatar-emma", detail: "Livres & culture" },
  { name: "Nathan Roy", handle: "nathan.code", avatar: "N", avatarClass: "avatar-nathan", detail: "Créateur numérique" },
  { name: "Maya Chen", handle: "maya.creative", avatar: "M", avatarClass: "avatar-karim", detail: "Design & idées" }
];

const SEED_STATE = {
  users: [],
  following: ["lucie_dev", "karim.photo"],
  posts: [
    {
      id: "seed-lucie",
      name: "Lucie Bernard",
      handle: "lucie_dev",
      avatar: "L",
      avatarClass: "avatar-lucie",
      time: "Il y a 12 min",
      body: "Petit rappel du jour : prendre le temps de faire les choses à son rythme, c’est aussi avancer. 🌿 #création",
      likes: 24,
      likedBy: [],
      views: 0,
      viewedBy: [],
      authorId: null,
      comments: [{ author: "Emma Laurent", text: "J’avais besoin de lire ça aujourd’hui 💙" }],
      attachments: []
    },
    {
      id: "seed-karim",
      name: "Karim Benali",
      handle: "karim.photo",
      avatar: "K",
      avatarClass: "avatar-karim",
      time: "Il y a 38 min",
      body: "Quelques images de ma balade au bord de l’eau ce matin. La lumière était incroyable ! #photo #création",
      likes: 58,
      likedBy: [],
      views: 0,
      viewedBy: [],
      authorId: null,
      comments: [
        { author: "Nathan Roy", text: "Les couleurs ont l’air superbes !" },
        { author: "Lucie Bernard", text: "Hâte de voir ça ✨" }
      ],
      attachments: []
    },
    {
      id: "seed-emma",
      name: "Emma Laurent",
      handle: "emma_lit",
      avatar: "E",
      avatarClass: "avatar-emma",
      time: "Il y a 1 h",
      body: "Je viens de finir un livre qui m’a complètement transportée. Vous lisez quoi en ce moment ? #lecture",
      likes: 17,
      likedBy: [],
      views: 0,
      viewedBy: [],
      authorId: null,
      comments: [],
      attachments: []
    },
    {
      id: "seed-nathan",
      name: "Nathan Roy",
      handle: "nathan.code",
      avatar: "N",
      avatarClass: "avatar-nathan",
      time: "Il y a 2 h",
      body: "Après plusieurs semaines à apprendre, mon petit projet web est enfin en ligne. Tellement content du résultat ! #tech #création",
      likes: 41,
      likedBy: [],
      views: 0,
      viewedBy: [],
      authorId: null,
      comments: [{ author: "Karim Benali", text: "Bravo pour le lancement !" }],
      attachments: []
    }
  ]
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function safeJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, character => ({
    "<": "\\u003c",
    ">": "\\u003e",
    "&": "\\u0026",
    "\u2028": "\\u2028",
    "\u2029": "\\u2029"
  })[character]);
}

function renderAttachment(attachment) {
  const url = `/uploads/${encodeURIComponent(attachment.storedName)}`;
  const label = escapeHtml(attachment.name);
  if (attachment.kind === "image") {
    return `<figure class="post-attachment image-attachment"><img src="${url}" alt="${label}" loading="lazy"></figure>`;
  }
  if (attachment.kind === "video") {
    return `<figure class="post-attachment video-attachment"><video controls preload="metadata"><source src="${url}" type="${escapeHtml(attachment.mime)}">Ton navigateur ne peut pas lire cette vidéo.</video><figcaption>${label}</figcaption></figure>`;
  }
  return `<a class="post-attachment file-attachment" href="${url}" download="${label}"><span aria-hidden="true">▤</span><span>${label}</span><small>${formatBytes(attachment.size)}</small></a>`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function avatarUrl(user) {
  return user && user.avatar
    ? `/uploads/${encodeURIComponent(user.avatar)}`
    : DEFAULT_AVATAR_URL;
}

function avatarImage(user, className = "avatar-image") {
  return `<img class="${className}" src="${escapeHtml(avatarUrl(user))}" alt="" loading="lazy">`;
}

function renderPost(post, user, state) {
  const liked = Boolean(user && post.likedBy.includes(user.id));
  const author = post.authorId ? state.users.find(item => item.id === post.authorId) : null;
  const comments = post.comments.map(comment =>
    `<p class="comment"><strong>${escapeHtml(comment.author)}</strong>${escapeHtml(comment.text)}</p>`
  ).join("");
  const attachments = post.attachments.map(renderAttachment).join("");
  const commentForm = post.commentsOpen
    ? `<section class="post-comments" aria-label="Commentaires"><div class="comment-list">${comments}</div>${user ? `<form class="comment-form" data-comment-form><input type="text" name="comment" maxlength="240" placeholder="Écrire un commentaire…" aria-label="Écrire un commentaire" required><button type="submit">Envoyer</button></form>` : `<a class="login-to-interact" href="/login">Connecte-toi pour commenter</a>`}</section>`
    : "";
  return `<article class="post-card" data-post-id="${escapeHtml(post.id)}">
    <header class="post-header">
      <span class="avatar ${escapeHtml(post.avatarClass)}" aria-hidden="true">${avatarImage(author)}</span>
      <div class="post-author"><strong>${escapeHtml(post.name)}</strong><span>@${escapeHtml(post.handle)} · ${escapeHtml(post.time)}</span></div>
      <span class="post-time" aria-hidden="true">···</span>
    </header>
    <p class="post-body">${escapeHtml(post.body)}</p>
    ${attachments ? `<div class="post-attachments">${attachments}</div>` : ""}
    <div class="post-actions">
      <button class="post-action${liked ? " liked" : ""}" type="button" data-action="like" aria-pressed="${liked}"${user ? "" : ` data-login-required="true"`}><span>${liked ? "♥" : "♡"}</span><span>${post.likes}</span></button>
      <button class="post-action comment-action" type="button" data-action="comments"><span>▢</span><span>${post.comments.length}</span></button>
    </div>
    ${commentForm}
  </article>`;
}

function validStore(value) {
  return value && Array.isArray(value.posts) && Array.isArray(value.users || []);
}

function replaceMarker(template, marker, value) {
  return template.split(marker).join(String(value));
}

function safeNextPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

async function readFormUrlEncoded(request, maxBytes = 16 * 1024) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new HttpError(413, "Le formulaire est trop volumineux.");
    chunks.push(chunk);
  }
  const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  return Object.fromEntries(params.entries());
}

async function passwordHash(password, salt) {
  return Buffer.from(await scryptAsync(password, salt, PASSWORD_HASH_BYTES)).toString("hex");
}

async function createUser({ name, handle, email, password }) {
  const salt = randomBytes(16).toString("hex");
  return {
    id: randomUUID(),
    name,
    handle,
    email,
    salt,
    passwordHash: await passwordHash(password, salt),
    following: [],
    createdAt: new Date().toISOString()
  };
}

function renderAccountPage(template, mode, error = "", values = {}, nextPath = "/") {
  const signup = mode === "signup";
  const fields = signup
    ? `<label>Nom affiché<input name="name" type="text" maxlength="40" autocomplete="name" value="${escapeHtml(values.name || "")}" required></label>
      <label>Nom d’utilisateur<input name="handle" type="text" minlength="3" maxlength="24" pattern="[A-Za-z0-9._-]+" autocomplete="username" value="${escapeHtml(values.handle || "")}" required><small>3 à 24 caractères : lettres, chiffres, point, tiret ou tiret bas.</small></label>
      <label>Adresse e-mail<input name="email" type="email" maxlength="254" autocomplete="email" value="${escapeHtml(values.email || "")}" required></label>
      <label>Mot de passe<input name="password" type="password" minlength="12" autocomplete="new-password" required><small>Utilise au moins 12 caractères.</small></label>`
    : `<label>Adresse e-mail<input name="email" type="email" maxlength="254" autocomplete="email" value="${escapeHtml(values.email || "")}" required></label>
      <label>Mot de passe<input name="password" type="password" autocomplete="current-password" required></label>`;
  const switchLink = signup
    ? `Déjà un compte ? <a href="/login?next=${encodeURIComponent(safeNextPath(nextPath))}">Se connecter</a>`
    : `Nouveau sur BlueBlog ? <a href="/signup?next=${encodeURIComponent(safeNextPath(nextPath))}">Créer un compte</a>`;
  const replacements = {
    "<!-- PAGE_TITLE -->": signup ? "Créer un compte" : "Connexion",
    "<!-- PAGE_HEADING -->": signup ? "Rejoins la communauté" : "Content de te revoir",
    "<!-- PAGE_INTRO -->": signup ? "Crée ton compte pour publier, suivre tes sujets préférés et consulter tes statistiques." : "Connecte-toi pour retrouver ton fil et tes publications.",
    "<!-- AUTH_ERROR -->": error ? `<p>${escapeHtml(error)}</p>` : "",
    "<!-- FORM_ACTION -->": signup ? "/signup" : "/login",
    "<!-- AUTH_FIELDS -->": fields,
    "<!-- NEXT_PATH -->": escapeHtml(safeNextPath(nextPath)),
    "<!-- SUBMIT_LABEL -->": signup ? "Créer mon compte" : "Se connecter",
    "<!-- SWITCH_LINK -->": switchLink
  };
  let html = template;
  for (const [marker, value] of Object.entries(replacements)) html = replaceMarker(html, marker, value);
  return html;
}

function extractTags(text) {
  return [...String(text).matchAll(/#([\p{L}\p{N}_-]{2,30})/gu)].map(match => `#${match[1].toLocaleLowerCase("fr")}`);
}

function getProfilePreferences(user, state) {
  const scores = new Map();
  for (const post of state.posts) {
    if (post.authorId === user.id) continue;
    let weight = 0;
    if (post.likedBy.includes(user.id)) weight += 4;
    weight += post.comments.filter(comment => comment.authorId === user.id).length * 3;
    if (user.following.includes(post.handle)) weight += 1.5;
    if (post.viewedBy.includes(user.id)) weight += 0.5;
    if (!weight) continue;
    for (const tag of extractTags(post.body)) scores.set(tag, (scores.get(tag) || 0) + weight);
  }
  return [...scores.entries()]
    .map(([tag, score]) => ({ tag, score: Math.round(score * 10) / 10 }))
    .sort((a, b) => b.score - a.score || a.tag.localeCompare(b.tag, "fr"))
    .slice(0, 8);
}

function rankPostsForUser(posts, user, state) {
  if (!user) return posts;
  const preferences = new Map(getProfilePreferences(user, state).map(item => [item.tag, item.score]));
  return posts.map((post, index) => {
    const topicScore = extractTags(post.body).reduce((score, tag) => score + (preferences.get(tag) || 0), 0);
    const followScore = user.following.includes(post.handle) ? 2 : 0;
    return { post, index, score: topicScore + followScore };
  }).sort((a, b) => b.score - a.score || a.index - b.index).map(item => item.post);
}

function clientPost(post, user, state) {
  const author = post.authorId ? state.users.find(item => item.id === post.authorId) : null;
  return {
    ...post,
    avatarUrl: avatarUrl(author),
    liked: Boolean(user && post.likedBy.includes(user.id)),
    commentsOpen: false
  };
}

function renderDashboard(template, user, state) {
  const posts = state.posts.filter(post => post.authorId === user.id);
  const totalViews = posts.reduce((total, post) => total + post.views, 0);
  const totalLikes = posts.reduce((total, post) => total + post.likes, 0);
  const totalComments = posts.reduce((total, post) => total + post.comments.length, 0);
  const postMarkup = posts.length
    ? posts.map(post => `<article class="dashboard-post">
        <p>${escapeHtml(post.body || "Publication avec pièce jointe")}</p>
        <div><span>${post.views} vue${post.views === 1 ? "" : "s"}</span><span>${post.likes} j’aime</span><span>${post.comments.length} commentaire${post.comments.length === 1 ? "" : "s"}</span></div>
      </article>`).join("")
    : `<p class="dashboard-empty">Tu n’as pas encore publié. <a href="/">Écris ta première publication depuis le fil.</a></p>`;
  const preferences = getProfilePreferences(user, state);
  const preferenceMarkup = preferences.length
    ? preferences.map(item => `<li><strong>${escapeHtml(item.tag)}</strong><span>Indice ${item.score}</span></li>`).join("")
    : `<li class="no-preferences">Interagis avec des publications pour découvrir tes préférences.</li>`;
  const avatar = avatarImage(user);
  const replacements = {
    "<!-- USER_AVATAR -->": avatar,
    "<!-- PROFILE_AVATAR -->": avatarImage(user, "profile-avatar-image"),
    "<!-- USER_NAME -->": escapeHtml(user.name),
    "<!-- POST_COUNT -->": posts.length,
    "<!-- VIEW_COUNT -->": totalViews,
    "<!-- LIKE_COUNT -->": totalLikes,
    "<!-- COMMENT_COUNT -->": totalComments,
    "<!-- DASHBOARD_POSTS -->": postMarkup,
    "<!-- PROFILE_PREFERENCES -->": preferenceMarkup
  };
  let html = template;
  for (const [marker, value] of Object.entries(replacements)) html = replaceMarker(html, marker, value);
  return html;
}

async function loadStore(dataDir = DATA_DIR) {
  const uploadDir = path.join(dataDir, "uploads");
  const storeFile = path.join(dataDir, "social.json");
  await fsp.mkdir(uploadDir, { recursive: true });
  try {
    const saved = JSON.parse(await fsp.readFile(storeFile, "utf8"));
    if (!validStore(saved)) throw new Error("Le fichier data/social.json n’a pas le format attendu.");
    saved.users ||= [];
    saved.posts.forEach(post => {
      post.likedBy ||= [];
      post.viewedBy ||= [];
      post.views = Number.isSafeInteger(post.views) && post.views >= 0 ? post.views : 0;
      post.authorId ||= null;
      post.likes = Number.isSafeInteger(post.likes) && post.likes >= 0 ? post.likes : 0;
      post.comments ||= [];
      post.comments.forEach(comment => { comment.authorId ||= null; });
    });
    return saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.writeFile(storeFile, JSON.stringify(SEED_STATE, null, 2), "utf8");
    return structuredClone(SEED_STATE);
  }
}

async function removeFiles(files) {
  await Promise.all(files.map(file => fsp.rm(file.path, { force: true })));
}

function validImageSignature(buffer, extension) {
  if (extension === ".png") return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (extension === ".jpg" || extension === ".jpeg") return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (extension === ".gif") return ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6));
  if (extension === ".webp") return buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  return false;
}

function parseProfileAvatar(request, uploadDir) {
  return new Promise((resolve, reject) => {
    let parser;
    try {
      parser = Busboy({
        headers: request.headers,
        limits: { fileSize: MAX_AVATAR_SIZE, files: 1, fields: 1, parts: 2 }
      });
    } catch {
      reject(new HttpError(400, "Formulaire de photo de profil invalide."));
      return;
    }

    const stagedFiles = [];
    const fileTasks = [];
    let failure = null;
    let settled = false;
    const fail = error => {
      if (!failure) failure = error;
    };

    parser.on("file", (field, stream, info) => {
      if (!info.filename) {
        fail(new HttpError(400, "Choisis une image de profil."));
        stream.resume();
        return;
      }
      const extension = path.extname(path.basename(info.filename.replace(/\\/g, "/"))).toLowerCase();
      const mime = AVATAR_TYPES[extension];
      if (field !== "avatar" || !mime) {
        fail(new HttpError(415, "Utilise une image PNG, JPG, GIF ou WebP."));
        stream.resume();
        return;
      }

      const storedName = `${randomUUID()}${extension}`;
      const destination = path.join(uploadDir, storedName);
      stagedFiles.push({ path: destination });
      stream.on("limit", () => fail(new HttpError(413, "La photo de profil doit faire au maximum 5 Mo.")));
      fileTasks.push(
        pipeline(stream, fs.createWriteStream(destination, { flags: "wx" })).then(async () => {
          if (stream.truncated) throw new HttpError(413, "La photo de profil doit faire au maximum 5 Mo.");
          const contents = await fsp.readFile(destination);
          if (!validImageSignature(contents, extension)) {
            throw new HttpError(415, "Le fichier ne semble pas être une image valide.");
          }
          return { storedName, path: destination };
        })
      );
    });
    parser.on("field", () => fail(new HttpError(400, "Champ de formulaire inattendu.")));
    parser.on("filesLimit", () => fail(new HttpError(413, "Une seule photo de profil peut être envoyée.")));
    parser.on("fieldsLimit", () => fail(new HttpError(400, "Champ de formulaire inattendu.")));
    parser.on("partsLimit", () => fail(new HttpError(400, "Formulaire de photo de profil invalide.")));
    parser.on("error", () => fail(new HttpError(400, "Impossible de lire la photo de profil envoyée.")));
    parser.on("close", async () => {
      if (settled) return;
      settled = true;
      const results = await Promise.allSettled(fileTasks);
      const taskFailure = results.find(result => result.status === "rejected");
      if (!failure && taskFailure) failure = taskFailure.reason;
      const avatar = results.find(result => result.status === "fulfilled")?.value;
      if (!failure && !avatar) failure = new HttpError(400, "Choisis une image de profil.");
      if (failure) {
        try {
          await removeFiles(stagedFiles);
        } catch (error) {
          console.error("Échec du nettoyage d’une photo de profil incomplète.", error);
        }
        reject(failure);
        return;
      }
      resolve(avatar);
    });
    request.on("aborted", () => fail(new HttpError(400, "L’envoi de la photo de profil a été interrompu.")));
    request.pipe(parser);
  });
}

function parseMultipart(request, uploadDir = UPLOAD_DIR) {
  return new Promise((resolve, reject) => {
    let parser;
    try {
      parser = Busboy({
        headers: request.headers,
        limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES, fields: 1, fieldSize: 2000, parts: MAX_FILES + 1 }
      });
    } catch {
      reject(new HttpError(400, "Formulaire d’envoi invalide."));
      return;
    }

    const fields = {};
    const stagedFiles = [];
    const fileTasks = [];
    let failure = null;
    let settled = false;

    const fail = error => {
      if (!failure) failure = error;
    };

    const finish = async () => {
      if (settled) return;
      settled = true;
      const results = await Promise.allSettled(fileTasks);
      const taskFailure = results.find(result => result.status === "rejected");
      if (!failure && taskFailure) failure = taskFailure.reason;

      if (failure) {
        try {
          await removeFiles(stagedFiles);
        } catch (error) {
          console.error("Échec du nettoyage d’un téléversement incomplet.", error);
        }
        reject(failure);
        return;
      }

      resolve({
        fields,
        files: results
          .filter(result => result.status === "fulfilled" && result.value)
          .map(result => result.value)
      });
    };

    parser.on("field", (name, value, info) => {
      if (name !== "text") {
        fail(new HttpError(400, "Champ de formulaire inattendu."));
        return;
      }
      if (info.valueTruncated) {
        fail(new HttpError(413, "Le texte de la publication est trop long."));
        return;
      }
      fields[name] = value;
    });

    parser.on("file", (field, stream, info) => {
      if (!info.filename) {
        stream.resume();
        return;
      }
      if (field !== "files") {
        fail(new HttpError(400, "Champ de fichier inattendu."));
        stream.resume();
        return;
      }
      const originalName = path.posix.basename(info.filename.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
      const extension = path.extname(originalName).toLowerCase();
      const type = FILE_TYPES[extension];
      if (!type) {
        fail(new HttpError(415, "Ce type de fichier n’est pas accepté."));
        stream.resume();
        return;
      }
      if (stagedFiles.length >= MAX_FILES) {
        fail(new HttpError(413, `Tu peux joindre au maximum ${MAX_FILES} fichiers.`));
        stream.resume();
        return;
      }

      const storedName = `${randomUUID()}${extension}`;
      const destination = path.join(uploadDir, storedName);
      const staged = { path: destination };
      stagedFiles.push(staged);
      let size = 0;
      stream.on("data", chunk => { size += chunk.length; });
      stream.on("limit", () => fail(new HttpError(413, "Chaque fichier doit faire au maximum 50 Mo.")));

      fileTasks.push(
        pipeline(stream, fs.createWriteStream(destination, { flags: "wx" })).then(() => {
          if (stream.truncated) throw new HttpError(413, "Chaque fichier doit faire au maximum 50 Mo.");
          if (size === 0) {
            return fsp.rm(destination, { force: true }).then(() => null);
          }
          return {
            storedName,
            name: originalName || `fichier${extension}`,
            mime: type.mime,
            kind: type.kind,
            size,
            path: destination
          };
        })
      );
    });

    parser.on("filesLimit", () => fail(new HttpError(413, `Tu peux joindre au maximum ${MAX_FILES} fichiers.`)));
    parser.on("fieldsLimit", () => fail(new HttpError(413, "Le formulaire contient trop de champs.")));
    parser.on("partsLimit", () => fail(new HttpError(413, "Le formulaire contient trop de parties.")));
    parser.on("error", () => fail(new HttpError(400, "Impossible de lire le formulaire envoyé.")));
    parser.on("close", () => { void finish(); });
    request.on("aborted", () => fail(new HttpError(400, "Le téléversement a été interrompu.")));
    request.pipe(parser);
  });
}

async function readJson(request, maxBytes = 8192) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new HttpError(413, "La requête est trop volumineuse.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Corps JSON invalide.");
  }
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

function sendError(response, error) {
  const status = error instanceof HttpError ? error.status : 500;
  if (status >= 500) console.error("Erreur du serveur BlueBlog.", error);
  if (response.headersSent) {
    response.destroy();
    return;
  }
  sendJson(response, status, { error: status >= 500 ? "Une erreur interne est survenue." : error.message });
}

async function serveFile(response, filePath, downloadName) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (error) {
    if (error.code === "ENOENT") throw new HttpError(404, "Fichier introuvable.");
    throw error;
  }
  if (!stat.isFile()) throw new HttpError(404, "Fichier introuvable.");

  const extension = path.extname(filePath).toLowerCase();
  const uploadType = FILE_TYPES[extension];
  const staticTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".png": "image/png"
  };
  const mime = uploadType ? uploadType.mime : staticTypes[extension] || "application/octet-stream";
  const inline = Boolean(staticTypes[extension]) || Boolean(uploadType && (uploadType.kind === "image" || uploadType.kind === "video"));
  response.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": stat.size,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
    "Content-Disposition": inline ? "inline" : `attachment; filename="${path.basename(downloadName || filePath).replace(/["\\\r\n]/g, "_")}"`
  });
  await pipeline(fs.createReadStream(filePath), response);
}

function renderPage(template, state, user) {
  const postsMarker = "<!-- SERVER_POSTS -->";
  const stateMarker = "<!-- SERVER_STATE -->";
  if (!template.includes(postsMarker) || !template.includes(stateMarker)) {
    throw new Error("Marqueur SSR manquant dans public/front/index.html.");
  }
  const following = user ? user.following : [];
  const followers = user
    ? state.users.filter(candidate => candidate.following.includes(user.handle)).length
    : 0;
  const sortedPosts = rankPostsForUser(state.posts, user, state);
  const clientState = {
    posts: sortedPosts.map(post => clientPost(post, user, state)),
    following,
    currentUser: user ? {
      id: user.id,
      name: user.name,
      handle: user.handle,
      avatar: user.name.trim().charAt(0).toLocaleUpperCase("fr"),
      avatarUrl: avatarUrl(user),
      avatarClass: "avatar-me"
    } : null
  };
  const accountLinks = user
    ? `<a href="/dashboard">Mon tableau de bord</a><span class="user-link"><span class="avatar avatar-small avatar-me">${avatarImage(user)}</span> ${escapeHtml(user.name)}</span><form action="/logout" method="post"><button type="submit">Déconnexion</button></form>`
    : `<a href="/login">Connexion</a><a href="/signup">Créer un compte</a>`;
  const dashboardLink = user
    ? `<a class="main-link dashboard-link" href="/dashboard">Tableau de bord</a>`
    : `<a class="main-link dashboard-link" href="/login?next=%2Fdashboard">Tableau de bord</a>`;

  const composerStart = "<!-- COMPOSER_START -->";
  const composerEnd = "<!-- COMPOSER_END -->";
  const start = template.indexOf(composerStart);
  const end = template.indexOf(composerEnd);
  if (start === -1 || end < start) throw new Error("Marqueurs du formulaire de publication manquants.");
  const composerContent = user
    ? template.slice(start + composerStart.length, end)
    : `<div class="guest-composer"><span class="avatar avatar-medium">${avatarImage(null)}</span><p><strong>Rejoins la conversation</strong><br>Connecte-toi ou crée un compte pour publier, aimer et commenter.</p><a class="auth-cta" href="/signup">Créer mon compte</a><a href="/login">Connexion</a></div>`;
  let html = template.slice(0, start) + composerContent + template.slice(end + composerEnd.length);
  html = replaceMarker(html, "<!-- ACCOUNT_LINKS -->", accountLinks);
  html = replaceMarker(html, "<!-- DASHBOARD_LINK -->", dashboardLink);
  html = replaceMarker(html, "<!-- USER_AVATAR -->", avatarImage(user, "profile-avatar-image"));
  html = replaceMarker(html, "<!-- COMPOSER_AVATAR -->", avatarImage(user));
  html = replaceMarker(html, "<!-- COMPOSER_NAME -->", user ? escapeHtml(user.name) : "toi");
  html = replaceMarker(html, "<!-- USER_HANDLE -->", user
    ? `${escapeHtml(user.name)} · @${escapeHtml(user.handle)}`
    : `Connecte-toi pour personnaliser ton fil`);
  html = replaceMarker(html, "<!-- FOLLOWING_COUNT -->", following.length);
  html = replaceMarker(html, "<!-- FOLLOWER_COUNT -->", followers);
  html = replaceMarker(html, "<!-- SERVER_POSTS -->", sortedPosts.map(post => renderPost(post, user, state)).join(""));
  html = replaceMarker(html, "<!-- SERVER_STATE -->", safeJson(clientState));
  return html;
}

async function createAppServer(options = {}) {
  const dataDir = options.dataDir || DATA_DIR;
  const uploadDir = path.join(dataDir, "uploads");
  const storeFile = path.join(dataDir, "social.json");
  let state = await loadStore(dataDir);
  const template = await fsp.readFile(path.join(FRONT_DIR, "index.html"), "utf8");
  const accountTemplate = await fsp.readFile(path.join(FRONT_DIR, "account.html"), "utf8");
  const dashboardTemplate = await fsp.readFile(path.join(FRONT_DIR, "dashboard.html"), "utf8");
  const sessions = new Map();
  const loginAttempts = new Map();
  let writeQueue = Promise.resolve();

  function persistState() {
    const snapshot = JSON.stringify(state, null, 2);
    const temporaryFile = path.join(dataDir, `social-${randomUUID()}.tmp`);
    const write = writeQueue.then(async () => {
      try {
        await fsp.writeFile(temporaryFile, snapshot, "utf8");
        await fsp.rename(temporaryFile, storeFile);
      } catch (error) {
        await fsp.rm(temporaryFile, { force: true });
        throw error;
      }
    });
    writeQueue = write.catch(() => {});
    return write;
  }

  function resolveUser(request) {
    const cookieHeader = request.headers.cookie || "";
    const token = cookieHeader.split(";").map(value => value.trim()).find(value => value.startsWith("bb_session="))?.slice("bb_session=".length);
    if (!token) return null;
    const session = sessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return state.users.find(user => user.id === session.userId) || null;
  }

  function sendHtml(response, html, status = 200, headers = {}) {
    response.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(html),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers
    });
    response.end(html);
  }

  function createSession(response, user) {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(token);
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + SESSION_TTL_MS;
    sessions.set(token, { userId: user.id, expiresAt });
    response.setHeader("Set-Cookie", `bb_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
  }

  async function verifyCredentials(email, password) {
    const user = state.users.find(candidate => candidate.email === email);
    const salt = user ? user.salt : DUMMY_PASSWORD_SALT;
    const candidateHash = Buffer.from(await scryptAsync(password, salt, PASSWORD_HASH_BYTES));
    const expectedHash = user ? Buffer.from(user.passwordHash, "hex") : Buffer.alloc(PASSWORD_HASH_BYTES);
    const matches = candidateHash.length === expectedHash.length && timingSafeEqual(candidateHash, expectedHash);
    return matches ? user : null;
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
      const pathname = decodeURIComponent(url.pathname);
      const currentUser = resolveUser(request);

      if (request.method === "GET" && (pathname === "/" || pathname === "/front/index.html")) {
        sendHtml(response, renderPage(template, state, currentUser));
        return;
      }

      if (request.method === "GET" && (pathname === "/login" || pathname === "/signup")) {
        if (currentUser) {
          response.writeHead(303, { Location: safeNextPath(url.searchParams.get("next") || "/dashboard") });
          response.end();
          return;
        }
        const mode = pathname === "/signup" ? "signup" : "login";
        sendHtml(response, renderAccountPage(accountTemplate, mode, "", {}, safeNextPath(url.searchParams.get("next") || "/")));
        return;
      }

      if (request.method === "POST" && pathname === "/signup") {
        if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers["content-type"] || "")) {
          throw new HttpError(415, "Le formulaire d’inscription doit être envoyé en URL encodée.");
        }
        const form = await readFormUrlEncoded(request);
        const name = String(form.name || "").trim();
        const handle = String(form.handle || "").trim();
        const email = String(form.email || "").trim().toLocaleLowerCase("en-US");
        const password = String(form.password || "");
        const nextPath = safeNextPath(form.next || "/");
        const values = { name, handle, email };
        let error = "";
        if (name.length < 2 || name.length > 40) error = "Le nom affiché doit contenir entre 2 et 40 caractères.";
        else if (!/^[A-Za-z0-9._-]{3,24}$/.test(handle)) error = "Le nom d’utilisateur doit contenir entre 3 et 24 caractères valides.";
        else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) error = "Saisis une adresse e-mail valide.";
        else if (password.length < 12 || password.length > 128) error = "Le mot de passe doit contenir entre 12 et 128 caractères.";
        else if (state.users.some(user => user.email === email || user.handle.toLocaleLowerCase("en-US") === handle.toLocaleLowerCase("en-US"))) {
          error = "Cette adresse e-mail ou ce nom d’utilisateur est déjà utilisé.";
        }
        if (error) {
          sendHtml(response, renderAccountPage(accountTemplate, "signup", error, values, nextPath), 400);
          return;
        }
        const user = await createUser({ name, handle, email, password });
        state.users.push(user);
        try {
          await persistState();
        } catch (persistError) {
          state.users = state.users.filter(item => item.id !== user.id);
          throw persistError;
        }
        createSession(response, user);
        response.writeHead(303, { Location: nextPath });
        response.end();
        return;
      }

      if (request.method === "POST" && pathname === "/login") {
        if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers["content-type"] || "")) {
          throw new HttpError(415, "Le formulaire de connexion doit être envoyé en URL encodée.");
        }
        const clientAddress = request.socket.remoteAddress || "unknown";
        const now = Date.now();
        let attempt = loginAttempts.get(clientAddress);
        if (!attempt || attempt.resetAt <= now) {
          attempt = { count: 0, resetAt: now + 15 * 60 * 1000 };
          loginAttempts.set(clientAddress, attempt);
        }
        if (attempt.count >= 10) {
          sendHtml(response, renderAccountPage(accountTemplate, "login", "Trop de tentatives. Réessaie dans quelques minutes.", {}, "/"), 429, {
            "Retry-After": String(Math.ceil((attempt.resetAt - now) / 1000))
          });
          return;
        }
        const form = await readFormUrlEncoded(request);
        const email = String(form.email || "").trim().toLocaleLowerCase("en-US");
        const password = String(form.password || "");
        const nextPath = safeNextPath(form.next || "/dashboard");
        const user = await verifyCredentials(email, password);
        if (!user) {
          attempt.count += 1;
          sendHtml(response, renderAccountPage(accountTemplate, "login", "Adresse e-mail ou mot de passe incorrect.", { email }, nextPath), 401);
          return;
        }
        loginAttempts.delete(clientAddress);
        createSession(response, user);
        response.writeHead(303, { Location: nextPath });
        response.end();
        return;
      }

      if (request.method === "POST" && pathname === "/logout") {
        const cookieHeader = request.headers.cookie || "";
        const token = cookieHeader.split(";").map(value => value.trim()).find(value => value.startsWith("bb_session="))?.slice("bb_session=".length);
        if (token) sessions.delete(token);
        response.writeHead(303, {
          Location: "/",
          "Set-Cookie": "bb_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
        });
        response.end();
        return;
      }

      if (request.method === "GET" && pathname === "/dashboard") {
        if (!currentUser) {
          response.writeHead(303, { Location: "/login?next=%2Fdashboard" });
          response.end();
          return;
        }
        sendHtml(response, renderDashboard(dashboardTemplate, currentUser, state));
        return;
      }

      if (request.method === "POST" && pathname === "/profile/avatar") {
        if (!currentUser) throw new HttpError(401, "Connecte-toi pour modifier ta photo de profil.");
        if (!/^multipart\/form-data(?:;|$)/i.test(request.headers["content-type"] || "")) {
          throw new HttpError(415, "La photo doit être envoyée en multipart/form-data.");
        }
        const uploaded = await parseProfileAvatar(request, uploadDir);
        const previousAvatar = currentUser.avatar || null;
        currentUser.avatar = uploaded.storedName;
        try {
          await persistState();
        } catch (error) {
          currentUser.avatar = previousAvatar;
          await fsp.rm(uploaded.path, { force: true });
          throw error;
        }
        if (previousAvatar && /^[0-9a-f-]{36}\.(?:png|jpe?g|gif|webp)$/i.test(previousAvatar)) {
          try {
            await fsp.rm(path.join(uploadDir, previousAvatar), { force: true });
          } catch (error) {
            console.error("Échec du nettoyage de l’ancienne photo de profil.", error);
          }
        }
        response.writeHead(303, { Location: "/dashboard" });
        response.end();
        return;
      }

      if (request.method === "POST" && (pathname === "/api/posts" || pathname === "/posts")) {
        if (!currentUser) throw new HttpError(401, "Connecte-toi pour publier.");
        if (!/^multipart\/form-data(?:;|$)/i.test(request.headers["content-type"] || "")) {
          throw new HttpError(415, "Le formulaire doit être envoyé en multipart/form-data.");
        }
        const { fields, files } = await parseMultipart(request, uploadDir);
        const body = String(fields.text || "").trim();
        if (body.length > 500) {
          await removeFiles(files);
          throw new HttpError(413, "Le texte de la publication dépasse 500 caractères.");
        }
        if (!body && files.length === 0) {
          throw new HttpError(400, "Ajoute du texte ou au moins un fichier.");
        }

        const post = {
          id: randomUUID(),
          name: currentUser.name,
          handle: currentUser.handle,
          avatar: currentUser.name.trim().charAt(0).toLocaleUpperCase("fr"),
          avatarClass: "avatar-me",
          time: "À l’instant",
          body,
          likes: 0,
          likedBy: [],
          views: 0,
          viewedBy: [],
          authorId: currentUser.id,
          comments: [],
          attachments: files.map(({ path: filePath, ...file }) => file)
        };
        state.posts.unshift(post);
        try {
          await persistState();
        } catch (error) {
          state.posts = state.posts.filter(item => item.id !== post.id);
          await removeFiles(files);
          throw error;
        }
        if (pathname === "/posts") {
          response.writeHead(303, { Location: "/" });
          response.end();
        } else {
          sendJson(response, 201, { post: clientPost(post, currentUser, state) });
        }
        return;
      }

      const viewMatch = pathname.match(/^\/api\/posts\/([^/]+)\/view$/);
      if (request.method === "POST" && viewMatch) {
        if (!currentUser) throw new HttpError(401, "Connecte-toi pour compter les vues.");
        const post = state.posts.find(item => item.id === viewMatch[1]);
        if (!post) throw new HttpError(404, "Publication introuvable.");
        const counted = post.authorId !== currentUser.id && !post.viewedBy.includes(currentUser.id);
        if (counted) {
          post.viewedBy.push(currentUser.id);
          post.views += 1;
          try {
            await persistState();
          } catch (error) {
            post.viewedBy = post.viewedBy.filter(id => id !== currentUser.id);
            post.views -= 1;
            throw error;
          }
        }
        sendJson(response, 200, { views: post.views, counted });
        return;
      }

      const likeMatch = pathname.match(/^\/api\/posts\/([^/]+)\/like$/);
      if (request.method === "POST" && likeMatch) {
        if (!currentUser) throw new HttpError(401, "Connecte-toi pour aimer une publication.");
        const post = state.posts.find(item => item.id === likeMatch[1]);
        if (!post) throw new HttpError(404, "Publication introuvable.");
        const liked = post.likedBy.includes(currentUser.id);
        const previousLikes = post.likes;
        if (liked) post.likedBy = post.likedBy.filter(id => id !== currentUser.id);
        else post.likedBy.push(currentUser.id);
        post.likes = Math.max(0, post.likes + (liked ? -1 : 1));
        try {
          await persistState();
        } catch (error) {
          if (liked) post.likedBy.push(currentUser.id);
          else post.likedBy = post.likedBy.filter(id => id !== currentUser.id);
          post.likes = previousLikes;
          throw error;
        }
        sendJson(response, 200, { id: post.id, liked: !liked, likes: post.likes });
        return;
      }

      const commentMatch = pathname.match(/^\/api\/posts\/([^/]+)\/comments$/);
      if (request.method === "POST" && commentMatch) {
        if (!currentUser) throw new HttpError(401, "Connecte-toi pour commenter.");
        const post = state.posts.find(item => item.id === commentMatch[1]);
        if (!post) throw new HttpError(404, "Publication introuvable.");
        const payload = await readJson(request);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new HttpError(400, "Corps de commentaire invalide.");
        }
        const text = typeof payload.text === "string" ? payload.text.trim() : "";
        if (!text || text.length > 240) throw new HttpError(400, "Le commentaire doit contenir entre 1 et 240 caractères.");
        const comment = { author: currentUser.name, authorId: currentUser.id, text };
        post.comments.push(comment);
        try {
          await persistState();
        } catch (error) {
          post.comments.pop();
          throw error;
        }
        sendJson(response, 201, { comment, count: post.comments.length });
        return;
      }

      if (request.method === "POST" && pathname === "/api/following") {
        if (!currentUser) throw new HttpError(401, "Connecte-toi pour suivre un profil.");
        const payload = await readJson(request);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new HttpError(400, "Corps de requête invalide.");
        }
        if (typeof payload.handle !== "string" || !SUGGESTIONS.some(item => item.handle === payload.handle)) {
          throw new HttpError(400, "Profil à suivre invalide.");
        }
        const previous = currentUser.following;
        currentUser.following = currentUser.following.includes(payload.handle)
          ? currentUser.following.filter(handle => handle !== payload.handle)
          : [...currentUser.following, payload.handle];
        try {
          await persistState();
        } catch (error) {
          currentUser.following = previous;
          throw error;
        }
        sendJson(response, 200, { following: currentUser.following });
        return;
      }

      if (request.method === "GET" && pathname.startsWith("/uploads/")) {
        const storedName = path.basename(pathname.slice("/uploads/".length));
        if (!/^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(storedName) || !FILE_TYPES[path.extname(storedName).toLowerCase()]) {
          throw new HttpError(404, "Fichier introuvable.");
        }
        await serveFile(response, path.join(uploadDir, storedName), storedName);
        return;
      }

      if (request.method === "GET") {
        if (pathname === "/front/account.html" || pathname === "/front/dashboard.html") {
          throw new HttpError(404, "Page introuvable.");
        }
        const relative = pathname === "/" ? "front/index.html" : pathname.slice(1);
        const filePath = path.resolve(PUBLIC_DIR, relative);
        if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) throw new HttpError(404, "Page introuvable.");
        await serveFile(response, filePath);
        return;
      }

      throw new HttpError(404, "Route introuvable.");
    } catch (error) {
      sendError(response, error);
    }
  });

  return server;
}

async function start() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error("PORT doit être un entier entre 1 et 65535.");
  }
  const server = await createAppServer();
  const host = process.env.HOST || "0.0.0.0";
  server.listen(PORT, host, () => {
    console.log(`BlueBlog SSR disponible sur http://${host}:${PORT}`);
    console.log("Limite : 4 fichiers par publication, 50 Mo par fichier.");
  });
}

if (require.main === module) {
  start().catch(error => {
    console.error("Impossible de démarrer BlueBlog.", error);
    process.exitCode = 1;
  });
}

module.exports = { createAppServer };
