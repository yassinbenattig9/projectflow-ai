When a request arrives, ProjectFlow compares the people who can take it and picks the highest score:

- **Skill (40%):** their level for this type of problem.
- **Free capacity (35%):** how much work they already carry.
- **Speed (15%):** how fast they solved this type before.
- **Time since the last ticket (10%).**

Only people who are **Available**, have the required skill level and are under their capacity are considered. Approved leave takes them out. If nobody fits, the ticket waits in the queue, most urgent first.

The ticket itself shows the score of each person, under "Why … has it".

## Changing the result

- Set skill levels in **Settings › Skills**. A level of 0 means the person never gets that type automatically.
- Set how many points each person can carry in **Settings › Members**, under **Capacity**.
- Set the **Required skill level** of each type in **Settings › Service catalog**.
- A manager can always reassign a ticket by hand.
