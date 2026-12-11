import assert from 'node:assert/strict';
import path from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';

import { getSettings } from '@server/lib/settings';
import { diffMainSettings } from '@server/lib/settings/mainSettingsAudit';
import logger from '@server/logger';
import router from '@server/routes';
import { setupTestDb } from '@server/test/db';
import type { Express } from 'express';
import express from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import session from 'express-session';
import request from 'supertest';

const LOGIN_FLAGS = [
  'localLogin',
  'mediaServerLogin',
  'plexLoginWithOtherMediaServer',
  'jellyfinQuickConnectOnly',
  'oidcLogin',
  'newPlexLogin',
] as const;

describe('diffMainSettings', () => {
  it('reports a login flag turning off with its old and new value', () => {
    assert.deepEqual(
      diffMainSettings(
        { plexLoginWithOtherMediaServer: true, localLogin: true },
        { plexLoginWithOtherMediaServer: false, localLogin: true }
      ),
      [{ key: 'plexLoginWithOtherMediaServer', from: true, to: false }]
    );
  });

  it('reports nothing for an unchanged section', () => {
    const main = { localLogin: true, enabledMediaCategories: { movie: true } };
    assert.deepEqual(diffMainSettings(main, structuredClone(main)), []);
  });

  it('names a changed string or object without its value', () => {
    const changes = diffMainSettings(
      { apiKey: 'old-secret', enabledMediaCategories: { modern: true } },
      { apiKey: 'new-secret', enabledMediaCategories: { modern: false } }
    );
    assert.deepEqual(changes, [
      { key: 'apiKey' },
      { key: 'enabledMediaCategories' },
    ]);
    assert.ok(!JSON.stringify(changes).includes('secret'));
  });
});

describe('POST /settings/main audit', () => {
  let app: Express;

  before(() => {
    app = express();
    app.use(express.json());
    app.use(
      session({
        secret: 'test-secret',
        cookie: { secure: 'auto' },
        resave: false,
        saveUninitialized: false,
      })
    );
    app.use(
      OpenApiValidator.middleware({
        apiSpec: path.join(process.cwd(), 'seerr-api.yml'),
        validateRequests: true,
        validateSecurity: false,
      })
    );
    app.use('/api/v1', router);
    app.use(
      (
        error: { status?: number; message?: string },
        _req: express.Request,
        res: express.Response,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        _next: express.NextFunction
      ) =>
        res
          .status(error.status ?? 500)
          .json({ status: error.status ?? 500, message: error.message })
    );
  });

  setupTestDb();

  beforeEach(() => {
    getSettings().main.localLogin = true;
  });

  // Settings are re-read from disk before every write, so the flags are set
  // through the route itself rather than in memory.
  const loginAsAdminWithFlagsOn = async () => {
    const agent = request.agent(app);
    const response = await agent
      .post('/api/v1/auth/local')
      .send({ email: 'admin@seerr.dev', password: 'test1234' });
    assert.equal(response.status, 200);
    const allOn = Object.fromEntries(LOGIN_FLAGS.map((flag) => [flag, true]));
    const set = await agent.post('/api/v1/settings/main').send(allOn);
    assert.equal(set.status, 200, JSON.stringify(set.body));
    for (const flag of LOGIN_FLAGS) {
      assert.equal(getSettings().main[flag], true, flag);
    }
    return agent;
  };

  const captureInfo = async (run: () => Promise<void>) => {
    const lines: { message: string; meta: Record<string, unknown> }[] = [];
    const original = logger.info.bind(logger);
    (logger as { info: unknown }).info = (
      message: string,
      meta: Record<string, unknown>
    ) => {
      lines.push({ message, meta });
      return logger;
    };
    try {
      await run();
    } finally {
      (logger as { info: unknown }).info = original;
    }
    return lines.filter((line) => line.message === 'Main settings changed');
  };

  it('keeps every login flag when a partial body changes something else', async () => {
    const admin = await loginAsAdminWithFlagsOn();
    const categories = { ...getSettings().main.enabledMediaCategories };
    const lines = await captureInfo(async () => {
      const response = await admin
        .post('/api/v1/settings/main')
        .send({ enabledMediaCategories: categories });
      assert.equal(response.status, 200, JSON.stringify(response.body));
    });

    for (const flag of LOGIN_FLAGS) {
      assert.equal(getSettings().main[flag], true, flag);
    }
    assert.equal(lines.length, 0);
  });

  it('keeps every formerly defaulted main setting when a partial body omits it', async () => {
    const admin = await loginAsAdminWithFlagsOn();
    const before = getSettings().main;
    // The opposite of each schema default the validator used to inject.
    const saved = {
      otherUsersAvailability:
        before.otherUsersAvailability === 'hide' ? 'distinguish' : 'hide',
      enable4k: !before.enable4k,
      trackEpisodeAvailability: !before.trackEpisodeAvailability,
      streamingRequestPolicy: {
        enabled: !before.streamingRequestPolicy?.enabled,
        condition: 'available',
        action: 'pending',
        allowUserOverride: true,
        rejectionMessage: 'Streaming already',
      },
    };
    const set = await admin.post('/api/v1/settings/main').send(saved);
    assert.equal(set.status, 200, JSON.stringify(set.body));

    const categories = { ...getSettings().main.enabledMediaCategories };
    const response = await admin
      .post('/api/v1/settings/main')
      .send({ enabledMediaCategories: categories });
    assert.equal(response.status, 200, JSON.stringify(response.body));

    const after = getSettings().main;
    assert.equal(after.otherUsersAvailability, saved.otherUsersAvailability);
    assert.equal(after.enable4k, saved.enable4k);
    assert.equal(
      after.trackEpisodeAvailability,
      saved.trackEpisodeAvailability
    );
    assert.equal(
      after.streamingRequestPolicy?.enabled,
      saved.streamingRequestPolicy.enabled
    );
  });

  it('logs an explicit login flag change with the acting user', async () => {
    const admin = await loginAsAdminWithFlagsOn();
    const lines = await captureInfo(async () => {
      const response = await admin
        .post('/api/v1/settings/main')
        .send({ plexLoginWithOtherMediaServer: false });
      assert.equal(response.status, 200, JSON.stringify(response.body));
    });

    assert.equal(getSettings().main.plexLoginWithOtherMediaServer, false);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].meta.label, 'Settings');
    assert.equal(typeof lines[0].meta.userId, 'number');
    assert.deepEqual(lines[0].meta.changed, [
      { key: 'plexLoginWithOtherMediaServer', from: true, to: false },
    ]);
  });
});
