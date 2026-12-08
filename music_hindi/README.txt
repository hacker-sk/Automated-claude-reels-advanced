Background songs for the Hindi shorts (used only when the package says "bgm": true).

HOW A SONG IS PICKED (music_picker.py, installed by run_hindi.py)
Every song has metadata in music_library.json: a 0..10 fit score for 17 story tags (sad, emotional_story, reflective, thought_provoking,
society_truth, love_story, sweet_romance, friendship, separation, spiritual, motivational, hope, wisdom, fact, nostalgia, self_love, intense),
plus energy, voice-over friendliness, how recognisable the song is, motif words and the second where the song should start.
Before every video ALL songs are ranked against the story and the best one is used; the top 5 and their scores are printed in the log.
The story = the package key bgm_profile {"tags": [...], "energy": 1-5} (written with every package), the words of the title, hook, description,
hashtags and narration (tags are inferred from them when there is no bgm_profile), and the old mood word (emotional / motivational / neutral).
The package key bgm_song (a file name without .mp3, for example "kun-faya-kun") forces one song.
A song is never tied to one genre: any song can win any story it fits.

INTRO SKIP: songs longer than 90 seconds start 10 to 20 seconds in (the song's "start" value), so the instrumental intro is not a big part of the reel.
Songs up to 90 seconds (the older 1 minute cuts) start at 0. If a song would run out before the video ends, its start is pulled back.

OLDER SONGS: emotional_NN, motivational_NN and neutral_NN are in the same library and compete in the same ranking. Their tags are guessed from the
genre word (emotional_04, emotional_05, emotional_03 and emotional_08 are known cuts, see their titles in music_library.json). Edit the numbers in
music_library.json after listening: a push takes effect on the next render. If the library is missing or fails, the old random mood picker is used.

SONGS come from the Google Drive folder "Bgm library for hindi reels". To add or change songs: add the file to Drive (link sharing on), add its entry to
music_manifest.json (name, Drive file id, size) and to music_library.json (tags), and push; the "Sync BGM from Drive" workflow copies the song here.
Files that are in this folder but not in music_library.json are not used once the library exists.
