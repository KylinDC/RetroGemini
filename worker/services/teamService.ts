const createTeamService = ({ dataStore }: { dataStore: any }) => {
  const sanitizeTeamForClient = (team: any) => {
    if (!team) return null;
    const { passwordHash, ...safeTeam } = team;
    return safeTeam;
  };

  const authenticateTeam = async (teamId: string, password: string) => {
    const team = await dataStore.loadTeam(teamId);
    if (!team) return { team: null, error: "team_not_found" };
    if (!password || team.passwordHash !== password) return { team: null, error: "invalid_password" };
    return { team, error: null };
  };

  const atomicUpdateTeam = async (teamId: string, updater: (team: any) => any) => {
    return dataStore.atomicTeamUpdate(teamId, updater);
  };

  return { sanitizeTeamForClient, authenticateTeam, atomicUpdateTeam };
};

export { createTeamService };
