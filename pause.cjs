// The deadline doubles as a turn identifier. Never apply a delayed pause to a new turn.
module.exports = function setPaused(room, body, fail, resume) {
  if (!room.deadline || room.deadline !== body.expectedDeadline || typeof body.paused !== 'boolean') fail(409, 'The timer changed. Try again.');
  if (body.paused === !!room.pausedMs) return;
  if (body.paused) {
    const left = room.deadline - Date.now();
    if (left <= 0) fail(409, 'Time is up.');
    clearTimeout(room.timer);
    room.timer = null;
    room.pausedMs = left;
  } else {
    const left = room.pausedMs;
    room.pausedMs = 0;
    room.deadline = Date.now() + left;
    resume(left);
  }
};
