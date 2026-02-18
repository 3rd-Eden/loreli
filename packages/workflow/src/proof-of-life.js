/**
 * Proof-of-life reactor handler factory.
 *
 * Creates a handler that scans open issues and PRs for proof-of-life
 * requests targeting agents in the local agents map, runs health
 * checks, and posts themed responses.
 *
 * Registered once at start and runs on every reactor tick.
 *
 * @module loreli/workflow/proof-of-life
 */
import { has, parse, mark } from 'loreli/marker';
import { logger } from 'loreli/log';

const log = logger('proof-of-life');

/**
 * Create the proof-of-life reactor handler.
 *
 * @param {object} orchestrator - Orchestrator with agents map and health().
 * @param {object} hub - GitHub hub for reading/posting comments.
 * @returns {function(string): Promise<void>} Reactor handler receiving repo.
 */
export function responder(orchestrator, hub) {
  return async function proofOfLife(repo) {
    const [issues, prs] = await Promise.all([
      hub.issues(repo, { state: 'open', labels: ['loreli'] }).catch(function noop() { return []; }),
      hub.pulls(repo, { state: 'open' }).catch(function noop() { return []; })
    ]);

    const items = [
      ...issues.map(function toItem(i) { return { number: i.number }; }),
      ...prs.map(function toItem(p) { return { number: p.number }; })
    ];

    for (const item of items) {
      const comments = await hub.comments(repo, item.number);

      for (const c of comments) {
        if (!has(c.body, 'proof-of-life')) continue;

        const data = parse(c.body, 'proof-of-life');
        if (!data?.agent) continue;

        const agent = orchestrator.agents.get(data.agent);
        if (!agent) continue;

        const responded = comments.some(function alreadyAlive(r) {
          if (!has(r.body, 'alive')) return false;
          const alive = parse(r.body, 'alive');
          return alive?.agent === data.agent && Number(alive.ts) > Number(data.ts);
        });
        if (responded) continue;

        const verdict = await orchestrator.health(data.agent);
        const aliveMarker = mark('alive', {
          agent: agent.identity.name,
          ts: String(Date.now()),
          status: verdict.status
        });
        const visible = `**${agent.identity.name}** is **${verdict.status}** — ${verdict.details}`;
        const body = `${visible}\n\n${aliveMarker}`;

        try {
          const scoped = hub.as(agent.identity, agent.role);
          await scoped.comment(repo, item.number, body);
          log.info(`proof-of-life: responded for ${data.agent} on #${item.number} — ${verdict.status}`);
        } catch (err) {
          log.warn(`proof-of-life: failed to respond for ${data.agent} on #${item.number}: ${err.message}`);
        }
      }
    }
  };
}
