// src/api/classroomApi.js
// Teacher ⇄ student homework. Mounted at /api/classroom — NOT /api/teacher, which is
// the AI teacher's identity (name, voice, avatar) and unrelated.
//
// The student endpoints take no student id: the server reads it from the token, so
// there is no way to ask for someone else's homework by changing a parameter.
import axiosInstance from './axiosInstance';

// ─── Teacher ─────────────────────────────────────────────────────────────────

export const getRoster = async () =>
  (await axiosInstance.get('/api/classroom/roster')).data.data.students;

export const addStudent = async (email) =>
  (await axiosInstance.post('/api/classroom/roster', { email })).data.data.student;

export const removeStudent = async (studentId) =>
  (await axiosInstance.delete(`/api/classroom/roster/${studentId}`)).data.data;

export const getAssignments = async () =>
  (await axiosInstance.get('/api/classroom/assignments')).data.data.assignments;

export const getAssignment = async (id) =>
  (await axiosInstance.get(`/api/classroom/assignments/${id}`)).data.data;

// body: { title, instructions, kind, otTestId|chapterId+sectionType, dueAt, studentIds }
export const createAssignment = async (body) =>
  (await axiosInstance.post('/api/classroom/assignments', body)).data.data;

export const archiveAssignment = async (id) =>
  (await axiosInstance.delete(`/api/classroom/assignments/${id}`)).data.data;

// ─── Student ─────────────────────────────────────────────────────────────────

export const getMyHomework = async () =>
  (await axiosInstance.get('/api/classroom/homework')).data.data.homework;

export const markHomeworkDone = async (assignmentId) =>
  (await axiosInstance.post(`/api/classroom/homework/${assignmentId}/done`)).data.data;

export default {
  getRoster, addStudent, removeStudent,
  getAssignments, getAssignment, createAssignment, archiveAssignment,
  getMyHomework, markHomeworkDone,
};
