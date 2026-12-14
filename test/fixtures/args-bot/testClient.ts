import * as disMock from '@dismock/client';
import { client } from './src/bot.ts';

export const testClient = disMock.testClient(client, { token: disMock.connection().token });
