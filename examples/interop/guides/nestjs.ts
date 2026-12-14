import {
	Body,
	ClassSerializerInterceptor,
	ConflictException,
	Controller,
	Injectable,
	Module,
	Post,
	UseInterceptors,
	ValidationPipe,
} from "@nestjs/common";
import { Exclude, Transform } from "class-transformer";
import { IsEmail, IsString, MinLength } from "class-validator";

export class RegisterUserDto {
	@IsString()
	@MinLength(1)
	name!: string;

	@IsEmail()
	@Transform(({ value }) => String(value).trim().toLowerCase())
	email!: string;

	@MinLength(8)
	password!: string;
}

export class UserView {
	id!: string;
	name!: string;
	email!: string;

	@Exclude()
	password!: string;

	constructor(partial: Partial<UserView>) {
		Object.assign(this, partial);
	}
}

@Injectable()
export class UsersService {
	private readonly users = new Map<string, UserView>();

	async register(dto: RegisterUserDto): Promise<UserView> {
		if (this.users.has(dto.email)) {
			throw new ConflictException("A user with this email already exists.");
		}
		const user = new UserView({
			...dto,
			id: crypto.randomUUID(),
			password: await Bun.password.hash(dto.password),
		});
		this.users.set(dto.email, user);
		return user;
	}
}

@Controller("users")
@UseInterceptors(ClassSerializerInterceptor)
export class UsersController {
	constructor(private readonly users: UsersService) {}

	@Post()
	async register(
		@Body(
			new ValidationPipe({
				whitelist: true,
				forbidNonWhitelisted: true,
				transform: true,
			}),
		)
		dto: RegisterUserDto,
	) {
		return { user: await this.users.register(dto) };
	}
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
