import { Simulator } from './simulator.ts';

const { PAGSMILE_APP_ID, PAGSMILE_SECURITY_KEY, SIMULATOR_PORT = '4010' } = process.env;
if (!PAGSMILE_APP_ID || !PAGSMILE_SECURITY_KEY) throw new Error('Defina PAGSMILE_APP_ID e PAGSMILE_SECURITY_KEY');

const { server } = new Simulator({ appId: PAGSMILE_APP_ID, securityKey: PAGSMILE_SECURITY_KEY });
server.listen(Number(SIMULATOR_PORT), () => console.log(`simulador na porta ${SIMULATOR_PORT}`));
for (const s of ['SIGTERM', 'SIGINT'] as const) {
  process.once(s, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
