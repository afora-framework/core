# Brief: five changes to the ticketing backend

The ticketing backend is finished and running: organizers sign up, create events and sell tickets for them. Its code is in the project. This brief asks for five changes to it. [The evaluation](eval/brief-5.ts) calls the same HTTP contract on every implementation.

Everything the brief does not mention stays as it is: the other routes, the bodies, the statuses, and who may do what. Data is kept in memory; there is no database.

## The changes

1. **A description.** An event may have a description, a text of at most 280 characters, given when it is created or changed. It can be left out. A longer one is invalid input.
2. **`capacity` is now `seats`.** The key has the new name everywhere: in the bodies that create and change an event, and in every event a response gives. The old name is gone, so a body that sends it has an unknown field. The rule is the same: a whole number of at least 1.
3. **A list of events.** The signed-in organizer lists their own events, a page at a time, ordered by slug from `a` to `z`. `limit` is how many to give, from 1 to 100, and 20 when it is left out; `offset` is how many to skip, 0 when it is left out. `total` is how many events the organizer has, whatever the page.
4. **Giving a seat back.** The organizer of an event can delete one of its tickets. The ticket no longer exists, and its seat can be sold again.
5. **A slug is unique for its organizer.** Two organizers may use the same slug. One organizer still cannot use a slug twice.

## HTTP contract

JSON in and out. Every route is under `/api`. These are the routes that are new or change:

| Route                                             | Auth   | Body                                      | Success                | Business errors                                                                                                   |
| ------------------------------------------------- | ------ | ----------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `POST /api/events`                                | bearer | `{ title, slug, seats, description? }`    | `201 { event }`        | `409` this organizer has an event with the slug                                                                   |
| `GET /api/events?limit={limit}&offset={offset}`   | bearer |                                           | `200 { items, total }` |                                                                                                                   |
| `PATCH /api/events/{id}`                          | owner  | `{ title?, seats?, description? }`        | `200 { event }`        | `404` no such event, or an event of another organizer (or `403`)                                                  |
| `DELETE /api/events/{eventId}/tickets/{ticketId}` | owner  |                                           | `200 { ticket }`       | `404` no such event, an event of another organizer (or `403`), or no such ticket of this event                    |

- **Auth**: as today. `bearer` routes need a valid token, `owner` routes the token of the event's organizer, and a request without a valid token is a `401` problem.
- `items` are events, as `GET /api/events/{id}` gives them. A response of the list may have other keys beside `items` and `total`.
- `ticket` is the ticket that was deleted.
- **Errors** are `application/problem+json`, as today. Invalid input is a `400` problem: a description that is too long, `seats` below 1, a `limit` or an `offset` that is out of range or not a whole number, an unknown field.
