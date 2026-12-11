<sub>[Dvarim docs](README.md) › Devices & sync</sub>

# Calendars

This page covers two things: your calendar's events showing up in Today and Upcoming, and your to-dos showing up in other apps through a CalDAV task list. Both are off until you set them up, and the first never writes anything to your calendars.

## Events in Today and Upcoming

Appointments aren't to-dos, but you want to see them next to the day's to-dos. With calendars set up, Today shows the day's events in a grey block at the top, each with its time in the calendar's colour, and Upcoming shows each day's events under that day's heading. Repeating events, moved and canceled occurrences, and all-day events that cover several days all show the way your calendar app shows them.

The events can come from two places.

**From your server.** I keep my calendars on my own Radicale server, and Dvarim's server reads them over CalDAV. Give it three settings, the address of your calendars (the collection that holds them, like `http://radicale:5232/yourname/`), a user name and a password:

```yaml
DVARIM_CALDAV_URL: http://radicale:5232/yourname/
DVARIM_CALDAV_USER: yourname
DVARIM_CALDAV_PASS: your-password
```

It only ever reads them, and it asks again at most once a minute. [Your own server](server.md) shows where these go.

**From the device.** When the Mac or Android app works on a folder instead of a server, it can show the device's own calendars, the ones in the Mac's Calendar app or on the phone. Nothing is asked for until you turn it on: on the Mac, **Use this Mac's calendars** in Settings… → Dvarim; on Android, **Show this device's calendars** in Settings → Calendar. The device asks you for permission once. If you said no and change your mind, it's in System Settings → Privacy & Security → Calendars on the Mac, and Settings → Apps → Dvarim → Permissions on Android.

## Choosing which calendars

![Settings → Calendar: Show calendar events turned on, two calendars ticked, and the to-do mirror's status below](images/settings-calendar.png)
*Settings → Calendar.*

In Settings → **Calendar**, **Show calendar events in Today and Upcoming lists** turns the whole thing on or off without forgetting your choices. Under it is every calendar with its colour and a checkbox. **All** and **None** tick or untick them together, and unticking them all really does mean none.

## Your to-dos in other apps

The server can also keep a copy of your open to-dos in a task list on your CalDAV server, called **Dvarim**, so that Tasks.org on Android, Apple Reminders or any other CalDAV app can show them. It goes both ways. Tick one off there and it's ticked in the Markdown file; change its title, dates or tags and those come back too; make a new one there and it lands in your Inbox; delete one and Dvarim moves it to the Trash, where you can still get it back.

A to-do's reminder goes over as a real alert, so Reminders and Tasks.org ring it at its time on its ⏳ day, as Dvarim does. In Reminders it shows with that time as its date when the to-do has no deadline. It comes back too: move a reminder to another time or day in Reminders and the to-do moves with it, take the alert off and the reminder goes, and a reminder you make there with a time lands on that day with its ⏰ set. If Dvarim on the Mac rings your reminders as well, you'll be told twice, so turn off one of the two.

Only what you actually change in the other app comes back. If the app saves its whole list again without you editing anything, as Reminders sometimes does, nothing changes in your files. Reminders has no start dates, only due dates, so a to-do's ⏳ date stays as it is in Dvarim whatever Reminders shows.

It's off unless you turn it on, because it writes to your calendar server:

```yaml
DVARIM_TASKSYNC: "1"           # turn the mirror on
DVARIM_TASKSYNC_EVERY: "300"   # seconds between rounds
DVARIM_TASKSYNC_SOMEDAY: "0"   # "1" sends Someday to-dos too
```

Every open to-do that isn't in Someday goes over, and a completed one is taken off the list, because that list is meant to be the work in front of you. Settings → Calendar, under "Your to-dos in other apps", says when it last ran and has a **Sync now** button.

A task in a CalDAV app can't say everything a Dvarim to-do can. There's no This Evening, no Someday, no headings and no checklists, and most apps don't tell a start date from a deadline. So Dvarim keeps those in fields of its own that other apps carry along without showing, and it only believes an app about the fields that app can actually express. If Tasks.org rewrites a task without Dvarim's fields, that's read as "no opinion", not as "cleared", so a round trip changes the title you changed and leaves the headings, checklist and This Evening exactly as they were. Dates are the exception: an app that drops a date means you cleared it.

To see the list in Tasks.org, add a CalDAV account pointing at your server, tick **Dvarim** among the lists it finds, and it appears as a list. A tick there reaches the Markdown file on the next round, within five minutes, or straight away if you press **Sync now**.

## To-dos with a time, on your calendar

A to-do with a reminder is really an appointment with yourself, so the server can put it on your calendar as well. Every open to-do that has a reminder on its ⏳ day shows up as a short event at that time, in a calendar of its own called **Dvarim to-dos**. Your calendar app then shows it among the day's appointments, on every device that has your CalDAV account. The event has no alert of its own, because the reminder already rings.

The calendar works a little the other way too. Drag one of those events to another time or day and the to-do's reminder moves with it. Delete one and the to-do stays on its day without a time. Make a new event with a time in the Dvarim to-dos calendar and it becomes a to-do with that reminder. Anything else you change on one of those events is put back the next round, because the to-do is the real thing and the event is only its picture.

Tick the to-do off and its event goes. Dvarim doesn't show this calendar in its own Today and Upcoming, so you never see a to-do there twice.

```yaml
DVARIM_TIMESYNC: "1"   # put to-dos with a time on the Dvarim to-dos calendar
```

It runs on the same timer as the to-do mirror. A phone that syncs with DAVx5 lists the new calendar but leaves it unticked until you tick it.

The details, including exactly what's sent, are in [Integrations](INTEGRATIONS.md).

<sub>Next: [Your own server](server.md) →</sub>
