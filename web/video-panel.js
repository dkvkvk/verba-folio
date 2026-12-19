// Callers only mount this disclosure in a submitted review. Loading the index is opt-in.
(function (root) {
  "use strict";
  const video = root.VerbaVideo;
  let loading;
  function readIndex() {
    return loading ||= fetch("./video-guides.json", { credentials: "same-origin", redirect: "error" })
      .then(response => response.ok ? response.json() : null)
      .catch(() => null)
      .then(index => {
        if (!index) loading = null; // Retry on the next expansion after connectivity returns.
        return index;
      });
  }

  function mount(parent, paper, question, { state, saveState, permitted }) {
    if (!parent || !paper?.paper_key || !permitted()) return;
    const box = document.createElement("details");
    box.className = "video-guide";
    const summary = document.createElement("summary");
    summary.textContent = "B 站视频讲解";
    const body = document.createElement("div");
    box.append(summary, body);
    parent.append(box);
    const live = () => box.isConnected && box.open && permitted();
    const rows = () => state.webRecords.videoLinks || [];
    let availableIndex;

    function draw(index) {
      if (!live()) return;
      const hit = video.resolve(paper, question, rows(), index);
      body.innerHTML = '<div class="muted" data-source></div><div class="row" data-actions></div>';
      const bar = body.querySelector("[data-actions]");
      const hint = document.createElement("small");
      hint.setAttribute("role", "status");
      bar.after(hint);
      const needsNetwork = event => {
        hint.textContent = "";
        if (navigator.onLine !== false) return false;
        event.preventDefault();
        hint.textContent = "当前离线。联网后再点此处打开 B 站，视频绑定仍可在本机编辑。";
        return true;
      };
      const link = (label, href) => {
        const a = document.createElement("a");
        Object.assign(a, { textContent: label, href, target: "_blank", rel: "noopener noreferrer", className: "btn-quiet" });
        a.addEventListener("click", needsNetwork);
        a.addEventListener("auxclick", needsNetwork);
        bar.append(a);
      };
      const button = (label, run) => {
        const b = document.createElement("button");
        Object.assign(b, { type: "button", className: "btn-secondary", textContent: label, onclick: run });
        bar.append(b);
      };
      if (hit) {
        const v = hit.clip;
        body.firstChild.textContent = [hit.label, v.title || v.bvid, v.uploader, "P" + v.p + " · " + v.t + " 秒"].filter(Boolean).join(" / ");
        button("播放讲解", event => {
          if (!live() || needsNetwork(event) || body.querySelector("iframe")) return;
          const frame = document.createElement("iframe");
          frame.title = "哔哩哔哩官方播放器";
          frame.allowFullscreen = true;
          frame.referrerPolicy = "no-referrer";
          frame.src = "https://player.bilibili.com/player.html?bvid=" + v.bvid + "&page=" + v.p + "&t=" + v.t + "&autoplay=0";
          bar.after(frame);
        });
        link("在 B 站打开", video.url(v));
      } else body.firstChild.textContent = "暂无指定讲解，可尝试搜索或绑定视频。";
      link("去 B 站搜索", video.search(paper, question));
      button("管理绑定", () => edit(index, hit));
    }

    function edit(index, hit) {
      if (!live()) return;
      body.innerHTML = '<form><select class="select-control" aria-label="绑定范围"></select>' +
        '<input class="input-control" aria-label="视频链接" placeholder="粘贴 BV 号或完整链接，可含 ?p=2&amp;t=1m30s" required maxlength="4096">' +
        '<div class="row"><button class="btn-primary">保存绑定</button><button type="button" class="btn-quiet" data-delete>删除绑定</button>' +
        '<button type="button" class="btn-quiet" data-cancel>取消</button></div><span role="alert"></span></form>';
      const form = body.firstChild, select = form.querySelector("select"), input = form.querySelector("input");
      const remove = form.querySelector("[data-delete]");
      for (const [key, label] of video.scopes(paper, question)) select.add(new Option(label, key));
      const current = () => rows().find(r => r.key === select.value);
      if (hit && rows().some(r => r.key === hit.key && !r.deleted)) select.value = hit.key;
      select.onchange = () => {
        const previous = current();
        remove.hidden = !previous || previous.deleted;
        input.value = remove.hidden ? "" : video.url(previous);
        form.querySelector("[role=alert]").textContent = "";
      };
      select.onchange();
      function commit(deleted) {
        if (!live()) return;
        try {
          const previous = current(), fields = deleted ? {} : video.parse(input.value);
          const updated_at = Math.max(Date.now() / 1000, (previous?.updated_at || 0) + 0.001);
          const row = { key: select.value, deleted, updated_at, ...fields };
          if (!deleted && previous?.bvid === fields.bvid) {
            if (previous.title) row.title = previous.title;
            if (previous.uploader) row.uploader = previous.uploader;
          }
          state.webRecords.videoLinks = video.merge([...rows(), row], true);
          saveState();
          document.querySelectorAll(".video-guide[open]").forEach(node => {
            if (node !== box) node.open = false;
          });
          draw(availableIndex || index);
        } catch (error) { form.querySelector("[role=alert]").textContent = error.message; }
      }
      form.onsubmit = event => { event.preventDefault(); commit(false); };
      remove.onclick = () => commit(true);
      form.querySelector("[data-cancel]").onclick = () => draw(availableIndex || index);
      input.focus();
    }
    box.ontoggle = () => {
      body.replaceChildren(); // Also destroys the official player on close.
      if (!live()) return;
      draw(null); // Search and personal links work even with a slow or unavailable index.
      readIndex().then(index => {
        availableIndex = index;
        if (index && !body.querySelector("form,iframe") && !body.querySelector("[role=status]")?.textContent) draw(index);
      });
    };
  }
  root.VerbaVideoPanel = { mount };
})(window);
