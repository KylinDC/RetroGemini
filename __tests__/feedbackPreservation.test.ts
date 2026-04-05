import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Tests for Feature 3: Preserve feedback when a team is deleted.
 *
 * When a team is deleted, its feedbacks should be moved to an
 * orphanedFeedbacks array in the persisted data, not destroyed.
 * All feedback-related endpoints should also search orphanedFeedbacks.
 */

describe('Feedback preservation on team deletion', () => {
  const dataStoreSource = readFileSync(
    join(__dirname, '..', 'worker', 'services', 'dataStore.ts'),
    'utf-8'
  );
  const teamRoutesSource = readFileSync(
    join(__dirname, '..', 'worker', 'routes', 'team.ts'),
    'utf-8'
  );
  const feedbackRoutesSource = readFileSync(
    join(__dirname, '..', 'worker', 'routes', 'feedback.ts'),
    'utf-8'
  );
  const superAdminRoutesSource = readFileSync(
    join(__dirname, '..', 'worker', 'routes', 'superAdmin.ts'),
    'utf-8'
  );

  describe('Data normalization', () => {
    it('should initialize orphanedFeedbacks in normalizePersistedData', () => {
      // normalizePersistedData should set orphanedFeedbacks = [] if missing
      expect(dataStoreSource).toContain("orphanedFeedbacks");
      expect(dataStoreSource).toContain("Array.isArray(base.orphanedFeedbacks)");
    });
  });

  describe('Team deletion handler', () => {
    it('should preserve feedbacks before removing the team', () => {
      // The team deletion handler should copy feedbacks to orphanedFeedbacks
      // before deleting the team record
      const deleteSection = teamRoutesSource.substring(
        teamRoutesSource.indexOf('app.post("/:teamId/delete"'),
        teamRoutesSource.indexOf('app.get("/exists')
      );

      // Should reference teamFeedbacks and orphanedFeedbacks
      expect(deleteSection).toContain('teamFeedbacks');
      expect(deleteSection).toContain('orphanedFeedbacks');
      expect(deleteSection).toContain('feedbacksToPreserve');

      // The preservation should happen BEFORE the team record deletion
      const preserveIndex = deleteSection.indexOf('feedbacksToPreserve');
      const deleteIndex = deleteSection.indexOf('deleteTeamRecord');
      expect(preserveIndex).toBeLessThan(deleteIndex);
    });
  });

  describe('Feedback loading endpoints', () => {
    it('should include orphaned feedbacks in /api/feedbacks/all', () => {
      const feedbacksAllSection = feedbackRoutesSource.substring(
        feedbackRoutesSource.indexOf('app.post("/all"'),
        feedbackRoutesSource.indexOf('app.post("/comment"')
      );

      expect(feedbacksAllSection).toContain('orphanedFeedbacks');
      expect(feedbacksAllSection).toContain('orphaned');
    });

    it('should include orphaned feedbacks in /api/super-admin/feedbacks', () => {
      const superAdminFeedbacksSection = superAdminRoutesSource.substring(
        superAdminRoutesSource.indexOf('app.post("/feedbacks"'),
        superAdminRoutesSource.indexOf('app.post("/backups/list"')
      );

      expect(superAdminFeedbacksSection).toContain('orphanedFeedbacks');
      expect(superAdminFeedbacksSection).toContain('orphaned');
    });
  });

  describe('Feedback operations on orphaned feedbacks', () => {
    it('should check orphaned feedbacks in team comment endpoint', () => {
      const commentSection = feedbackRoutesSource.substring(
        feedbackRoutesSource.indexOf('app.post("/comment"'),
        feedbackRoutesSource.indexOf('app.post("/comment/delete"')
      );

      expect(commentSection).toContain('orphanedFeedbacks');
    });

    it('should check orphaned feedbacks in team comment delete endpoint', () => {
      const commentDeleteSection = feedbackRoutesSource.substring(
        feedbackRoutesSource.indexOf('app.post("/comment/delete"'),
        feedbackRoutesSource.indexOf('app.post("/delete"')
      );

      expect(commentDeleteSection).toContain('orphanedFeedbacks');
    });

    it('should check orphaned feedbacks in super-admin feedback update endpoint', () => {
      const updateSection = superAdminRoutesSource.substring(
        superAdminRoutesSource.indexOf('app.post("/feedbacks"'),
        superAdminRoutesSource.indexOf('app.post("/backups/list"')
      );

      expect(updateSection).toContain('orphanedFeedbacks');
    });

    it('should check orphaned feedbacks in super-admin feedback delete endpoint', () => {
      const deleteSection = superAdminRoutesSource.substring(
        superAdminRoutesSource.indexOf('app.post("/feedbacks"'),
        superAdminRoutesSource.indexOf('app.post("/backups/list"')
      );

      expect(deleteSection).toContain('orphanedFeedbacks');
    });

    it('should check orphaned feedbacks in super-admin feedback comment endpoint', () => {
      const commentSection = superAdminRoutesSource.substring(
        superAdminRoutesSource.indexOf('app.post("/feedbacks"'),
        superAdminRoutesSource.indexOf('app.post("/backups/list"')
      );

      expect(commentSection).toContain('orphanedFeedbacks');
    });
  });

  describe('Feedback preservation data flow', () => {
    it('should copy teamId and teamName from the deleted team', () => {
      expect(teamRoutesSource).toContain('teamId: f.teamId || team.id');
      expect(teamRoutesSource).toContain('teamName: f.teamName || team.name');
    });
  });
});
