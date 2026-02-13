# loreli/identity

Themed agent naming with provider-based yin/yang pairing. Zero dependencies.

When OpenAI agents create work, Anthropic agents review it (and vice versa), creating adversarial quality checks through themed identity assignment. Multi-provider backends like Cursor Agent are assigned to the faction matching their configured model's provider.

## API Reference

### `Identity`

Represents a unique, themed agent identity.

```js
import { Identity } from 'loreli/identity';

const id = new Identity({
  name: 'optimus', instance: 0, faction: 'autobots',
  provider: 'openai', model: 'gpt-4o', theme: 'transformers'
});

id.name;       // 'optimus-0'
id.character;  // 'optimus'
id.faction;    // 'autobots'
id.provider;   // 'openai'
id.toJSON();   // serializable plain object
id.labels();   // ['loreli', 'provider:openai', 'model:gpt-4o']
id.labels('action'); // ['loreli', 'provider:openai', 'model:gpt-4o', 'role:action']
```

#### `identity.labels(role?)` → string[]

Generate GitHub label names that identify this agent. Model names are converted to human-readable display names (e.g. `claude-sonnet-4` instead of `claude-sonnet-4-20250514`). Pass an optional `role` to include a `role:` label.

This is the single source of truth for what labels an agent should apply to GitHub issues and PRs.

### `Registry`

Manages identity assignment, tracking, and yin/yang pairing.

```js
import { Registry } from 'loreli/identity';

const registry = new Registry();

// Acquire an identity
const agent = registry.acquire('transformers', 'openai', 'gpt-4o');
// -> Identity { name: 'optimus-0', faction: 'autobots' }

// Find the polar opposite for review
const opp = registry.opposite(agent);
// -> { provider: 'anthropic', faction: 'decepticons' }

// List all active identities
registry.active(); // [Identity, ...]

// Release when agent is done
registry.release(agent);
```

#### `registry.acquire(theme, provider, model?)` → Identity

Assigns the next available character name from the theme's faction. Characters are round-robin; when all 10 are used, instance counters increment (e.g. `optimus-0`, then `optimus-1`).

#### `registry.release(identity)`

Returns an identity to the pool.

#### `registry.active()` → Identity[]

Returns all currently active identities.

#### `registry.opposite(identity)` → { provider, faction }

Returns the opposing provider and faction for yin/yang review pairing.

## Themes

| Theme | OpenAI (Yang) | Anthropic (Yin) |
|-------|---------------|-----------------|
| `transformers` | Autobots (Optimus, Bumblebee, Jazz, ...) | Decepticons (Megatron, Starscream, ...) |
| `pokemon` | Fire (Charizard, Arcanine, ...) | Water (Blastoise, Gyarados, ...) |
| `marvel` | Avengers (IronMan, Captain, Thor, ...) | X-Men (Wolverine, Cyclops, ...) |
| `digimon` | Vaccine (Agumon, Gabumon, ...) | Virus (Devimon, Myotismon, ...) |

Each faction contains 10 characters.

## Naming Convention

Names follow `{character}-{instance}` where instance increments per reuse: `optimus-0`, `optimus-1`. This ensures uniqueness across sessions.
