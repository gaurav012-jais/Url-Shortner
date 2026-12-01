export interface DbSslInput {
  isProduction: boolean;
  databaseUrl?: string;
  dbSsl?: string;
  dbSslRejectUnauthorized?: string;
  dbSslCa?: string;
}

export function resolveDbSslConfig(
  input: DbSslInput,
): false | { rejectUnauthorized: boolean; ca?: string } {
  const { isProduction, databaseUrl, dbSsl, dbSslRejectUnauthorized, dbSslCa } = input;
  const isCloudDb = Boolean(
    databaseUrl &&
      (databaseUrl.includes('supabase.co') ||
        databaseUrl.includes('neon.tech') ||
        databaseUrl.includes('pooler')),
  );
  const useSsl = dbSsl === 'true' || isCloudDb || (isProduction && dbSsl !== 'false');
  if (!useSsl) return false;

  const rejectUnauthorized =
    dbSslRejectUnauthorized !== undefined
      ? dbSslRejectUnauthorized === 'true'
      : !isCloudDb;

  return {
    rejectUnauthorized,
    ...(dbSslCa ? { ca: dbSslCa.replace(/\\n/g, '\n') } : {}),
  };
}
