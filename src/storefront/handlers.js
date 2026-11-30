import { logFailure } from "../nudge.js";
import { catalog } from "./catalog.js";
import { applyAction, defaults, details, home, pipeline, restore, sandbox } from "./views.js";

const rejectedLayout = new Set(["invalid_blocks", "invalid_arguments", "invalid_view", "view_too_large"]);
const filterActions = new Set(["bst_filter", "bst_category", "bst_closed", "bst_previous", "bst_next"]);

function safe(listener) {
  return async (args) => {
    try {
      await listener(args);
    } catch (error) {
      logFailure("storefront", error);
    }
  };
}

function sandboxInput(view) {
  return Object.entries(view?.values ?? {}).find(([, block]) => block.post);
}

export function registerStorefront(app, teamId, items = catalog) {
  const pending = new Map();

  function publish(user, view, action, client) {
    const previous = pending.get(user) ?? Promise.resolve();
    const update = previous.catch(() => undefined).then(async (saved) => {
      const current = saved ?? restore(view);
      const next = action ? applyAction(current, action) : {...current, kind: defaults.kind, page: 0};
      const rendered = home(next, items);
      const payload = {user_id: user, view: rendered};
      try {
        await client.views.publish(payload);
      } catch (error) {
        if (!rejectedLayout.has(error?.data?.error) || !rendered.blocks.some(b => b.type === "layout")) throw error;
        const blocks = rendered.blocks.flatMap(block => block.type === "layout" ? block.fallback : [block]);
        await client.views.publish({...payload, view: {...rendered, blocks}});
      }
      return restore(rendered);
    });
    pending.set(user, update);
    return update.finally(() => {
      if (pending.get(user) === update) pending.delete(user);
    });
  }

  app.event("app_home_opened", safe(async ({body, event, client}) => {
    if (body.team_id === teamId && event.tab === "home") await publish(event.user, event.view, null, client);
  }));

  app.action(/^bst_/, safe(async ({ack, body, action, client}) => {
    await ack();
    if (body.team?.id !== teamId || !body.view) return;
    const {view, trigger_id} = body;
    const id = action.action_id;
    if (view.type === "home" && view.callback_id === "bst_browse") {
      if (filterActions.has(id)) return publish(body.user.id, view, action, client);
      if (id === "bst_detail") {
        const item = items.find(row => row.id === action.value);
        if (item) await client.views.open({trigger_id, view: details(item)});
      }
      return;
    }
    if (view.type !== "modal") return;
    if (view.callback_id === "bst_detail_view" && id === "bst_source") {
      return client.views.push({trigger_id, view: pipeline(action.value, items)});
    }
    if (view.callback_id === "bst_pipeline_view") {
      if (id === "bst_try") return client.views.push({trigger_id, view: sandbox()});
      if (id === "bst_inspect") return client.views.update({view_id: view.id, hash: view.hash,
        view: pipeline(action.selected_option?.value, items)});
    }
    if (view.callback_id === "bst_sandbox" && (id === "bst_sold" || id === "bst_reset")) {
      const raw = sandboxInput(body.state ?? view.state)?.[1].post.value ?? "";
      return client.views.update({view_id: view.id, hash: view.hash,
        view: id === "bst_reset" ? sandbox() : sandbox(raw, true, true)});
    }
  }));

  app.view("bst_sandbox", safe(async ({ack, body, view}) => {
    const input = sandboxInput(view.state);
    if (body.team?.id !== teamId || !input) return ack();
    const [blockId, {post}] = input;
    if (!post.value?.trim()) {
      return ack({response_action: "errors", errors: {[blockId]: "Enter a fictional listing to parse."}});
    }
    return ack({response_action: "update", view: sandbox(post.value, false, true)});
  }));
}
