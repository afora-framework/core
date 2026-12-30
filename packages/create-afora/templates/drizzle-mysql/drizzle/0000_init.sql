CREATE TABLE `user` (
	`id` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
	`createdAt` datetime(3) NOT NULL,
	`updatedAt` datetime(3),
	`deletedAt` datetime(3),
	`name` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
	`email` varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
	`password` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
	CONSTRAINT `user_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_email_unique` UNIQUE(`email`)
);
