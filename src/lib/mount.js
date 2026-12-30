'use strict';
// Linux: an AppImage runs out of a folder that is made anew each time, /tmp/.mount_ and the first six letters of its name
// and six random ones. Those letters; '' for any other file.
module.exports = { mountOf: (file) => (/\.AppImage$/i.test(file) ? file.split('/').pop().slice(0, 6) : '') };
