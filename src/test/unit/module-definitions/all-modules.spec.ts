jest.mock('../../../module/core-module/infra/logger/logger.service', () => ({
  MyLogger: class MyLogger {},
}));
const { AppModule } = require('../../../app.module') as { AppModule: unknown };
const { AuthModule } =
  require('../../../module/core-module/auth/auth.module') as {
    AuthModule: unknown;
  };
const { UserModule } =
  require('../../../module/core-module/user/user.module') as {
    UserModule: unknown;
  };
const { FilmModule } =
  require('../../../module/theater-module/film/film.module') as {
    FilmModule: unknown;
  };
const { CinemaModule } =
  require('../../../module/theater-module/cinema/cinema.module') as {
    CinemaModule: unknown;
  };
const { SeatModule } =
  require('../../../module/theater-module/seat/seat.module') as {
    SeatModule: unknown;
  };
const { TicketModule } =
  require('../../../module/theater-module/ticket/ticket.module') as {
    TicketModule: unknown;
  };
const { EmailModule } =
  require('../../../module/core-module/infra/email/email.module') as {
    EmailModule: unknown;
  };
const { RedisModule } =
  require('../../../module/core-module/infra/redis/redis.module') as {
    RedisModule: unknown;
  };
const { RabbitmqModule } =
  require('../../../module/core-module/infra/rabbitmq/rabbitmq.module') as {
    RabbitmqModule: unknown;
  };
describe('Module Definitions', () => {
  it('all module classes should be defined', () => {
    expect(AppModule).toBeDefined();
    expect(AuthModule).toBeDefined();
    expect(UserModule).toBeDefined();
    expect(FilmModule).toBeDefined();
    expect(CinemaModule).toBeDefined();
    expect(SeatModule).toBeDefined();
    expect(TicketModule).toBeDefined();
    expect(EmailModule).toBeDefined();
    expect(RedisModule).toBeDefined();
    expect(RabbitmqModule).toBeDefined();
  });
});
