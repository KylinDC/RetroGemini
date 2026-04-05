import { Hono } from "hono";

const createFeedbackRoutes = ({
  dataStore,
  teamService
}: {
  dataStore: any;
  teamService: any;
}) => {
  const app = new Hono();

  app.post("/create", async (c) => {
    const { teamId, password, feedback } = await c.req.json();
    const { team, error } = await teamService.authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!feedback || !feedback.type || !feedback.title || !feedback.description) {
      return c.json({ error: "missing_feedback_data" }, 400);
    }

    const newFeedback = {
      id: `feedback_${crypto.randomUUID().slice(0, 9)}`,
      teamId,
      teamName: team.name,
      type: feedback.type,
      title: String(feedback.title).trim().slice(0, 100),
      description: String(feedback.description).trim().slice(0, 2000),
      images: feedback.images || undefined,
      submittedBy: feedback.submittedBy,
      submittedByName: feedback.submittedByName,
      submittedAt: new Date().toISOString(),
      isRead: false,
      status: "pending",
      comments: []
    };

    await dataStore.atomicTeamUpdate(teamId, (t: any) => {
      if (!t.teamFeedbacks) t.teamFeedbacks = [];
      t.teamFeedbacks.unshift(newFeedback);
      return t;
    });

    return c.json({ success: true, feedback: newFeedback });
  });

  app.post("/all", async (c) => {
    const { teamId, password } = await c.req.json();
    const { error } = await teamService.authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);

    const teams = await dataStore.loadAllTeams();
    const meta = await dataStore.loadMetaData();
    const feedbacks = teams.flatMap((team: any) =>
      (team.teamFeedbacks || []).map((feedback: any) => ({
        ...feedback,
        teamId: feedback.teamId || team.id,
        teamName: feedback.teamName || team.name,
        isRead: feedback.isRead ?? false,
        status: feedback.status || "pending",
        comments: feedback.comments || []
      }))
    );
    const orphaned = (meta.orphanedFeedbacks || []).map((feedback: any) => ({
      ...feedback,
      isRead: feedback.isRead ?? false,
      status: feedback.status || "pending",
      comments: feedback.comments || []
    }));
    feedbacks.push(...orphaned);
    feedbacks.sort((a: any, b: any) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    return c.json({ feedbacks });
  });

  app.post("/comment", async (c) => {
    const { teamId, password, feedbackTeamId, feedbackId, authorId, authorName, content } = await c.req.json();
    const { error } = await teamService.authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!feedbackTeamId || !feedbackId || !authorId || !authorName || !content) {
      return c.json({ error: "missing_comment_data" }, 400);
    }

    const requestingTeam = await dataStore.loadTeam(teamId);
    const comment = {
      id: `comment_${Date.now()}_${crypto.randomUUID().slice(0, 5)}`,
      feedbackId,
      teamId,
      teamName: requestingTeam ? requestingTeam.name : "Unknown Team",
      authorId,
      authorName,
      content: String(content).trim().slice(0, 1000),
      createdAt: new Date().toISOString()
    };

    let found = false;
    const feedbackTeam = await dataStore.loadTeam(feedbackTeamId);
    if (feedbackTeam?.teamFeedbacks) {
      const feedback = feedbackTeam.teamFeedbacks.find((f: any) => f.id === feedbackId);
      if (feedback) {
        found = true;
        await dataStore.atomicTeamUpdate(feedbackTeamId, (t: any) => {
          const fb = (t.teamFeedbacks || []).find((f: any) => f.id === feedbackId);
          if (!fb) return null;
          if (!fb.comments) fb.comments = [];
          fb.comments.push(comment);
          return t;
        });
      }
    }
    if (!found) {
      await dataStore.atomicMetaUpdate((meta: any) => {
        if (!Array.isArray(meta.orphanedFeedbacks)) return null;
        const feedback = meta.orphanedFeedbacks.find((f: any) => f.id === feedbackId);
        if (!feedback) return null;
        if (!feedback.comments) feedback.comments = [];
        feedback.comments.push(comment);
        return meta;
      });
    }
    return c.json({ success: true, comment });
  });

  app.post("/comment/delete", async (c) => {
    const { teamId, password, feedbackTeamId, feedbackId, commentId } = await c.req.json();
    const { error } = await teamService.authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!feedbackTeamId || !feedbackId || !commentId) return c.json({ error: "missing_comment_data" }, 400);

    let found = false;
    const feedbackTeam = await dataStore.loadTeam(feedbackTeamId);
    if (feedbackTeam?.teamFeedbacks) {
      const feedback = feedbackTeam.teamFeedbacks.find((f: any) => f.id === feedbackId);
      if (feedback) {
        found = true;
        await dataStore.atomicTeamUpdate(feedbackTeamId, (t: any) => {
          const fb = (t.teamFeedbacks || []).find((f: any) => f.id === feedbackId);
          if (!fb?.comments) return null;
          const comment = fb.comments.find((entry: any) => entry.id === commentId);
          if (!comment || comment.teamId !== teamId) return null;
          fb.comments = fb.comments.filter((entry: any) => entry.id !== commentId);
          return t;
        });
      }
    }
    if (!found) {
      await dataStore.atomicMetaUpdate((meta: any) => {
        if (!Array.isArray(meta.orphanedFeedbacks)) return null;
        const feedback = meta.orphanedFeedbacks.find((f: any) => f.id === feedbackId);
        if (!feedback?.comments) return null;
        const comment = feedback.comments.find((entry: any) => entry.id === commentId);
        if (!comment || comment.teamId !== teamId) return null;
        feedback.comments = feedback.comments.filter((entry: any) => entry.id !== commentId);
        return meta;
      });
    }
    return c.json({ success: true });
  });

  app.post("/delete", async (c) => {
    const { teamId, password, feedbackId } = await c.req.json();
    const { error } = await teamService.authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!feedbackId) return c.json({ error: "missing_feedback_id" }, 400);

    await dataStore.atomicTeamUpdate(teamId, (t: any) => {
      if (!t.teamFeedbacks) return null;
      t.teamFeedbacks = t.teamFeedbacks.filter((f: any) => f.id !== feedbackId);
      return t;
    });
    return c.json({ success: true });
  });

  return app;
};

export { createFeedbackRoutes };
